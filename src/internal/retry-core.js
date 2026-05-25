// Ядро retry(): исполнение попыток, паузы между ними, отмена,
// уведомления. Сам retry() здесь создаётся фабрикой — это нужно,
// чтобы в тестах подставить поддельные часы и random; снаружи пакета
// фабрика недоступна.

'use strict';

const { RetryError } = require('./errors.js');
const { toSnapshot } = require('./snapshot.js');
const { ErrorHistory } = require('./history.js');
const { validateRetryArgs } = require('./validate.js');
const { computeDelay } = require('./backoff.js');
const { realTimeSource } = require('./time-source.js');
const { realRandomSource } = require('./random-source.js');

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_MAX_ERROR_HISTORY = 100;
const DEFAULT_BACKOFF = { type: 'exponential', base: 1000, max: 30000 };

// Получить ошибку, которой завершится retry() при отмене.
// Если пользователь вызвал controller.abort(reason) с аргументом —
// отдаём этот reason как есть, не подменяя. Если abort() вызван без
// аргумента — создаём свою ошибку с привычным name 'AbortError'.
/**
 * @param {AbortSignal} signal
 * @returns {unknown}
 */
function makeCancellationError(signal) {
  if (signal && signal.reason !== undefined) {
    return signal.reason;
  }
  const err = new Error('operation was aborted');
  err.name = 'AbortError';
  return err;
}

// Повесить пустой обработчик на «брошенный» промис.
// Когда retry() уже отменён, исходная операция всё ещё доигрывает и
// может позже завершиться реджектом. Без обработчика такой reject
// стал бы unhandled rejection и мог уронить процесс. Пустые .then
// поглощают и успех, и ошибку.
/**
 * @param {Promise<unknown>} p
 */
function silence(p) {
  Promise.resolve(p).then(
    () => {},
    () => {},
  );
}

// Собрать функцию retry с конкретным окружением (часы + random).
// По умолчанию — настоящие; тест передаёт свои.
/**
 * @param {object} [env]
 * @param {import('./time-source.js').TimeSource} [env.timeSource]
 * @param {import('./random-source.js').RandomSource} [env.randomSource]
 */
function createRetry(env) {
  const timeSource = (env && env.timeSource) || realTimeSource;
  const randomSource = (env && env.randomSource) || realRandomSource;

  /**
   * Повторять асинхронную операцию при временном сбое.
   * @template T
   * @param {(ctx: {attempt:number, signal:AbortSignal|undefined}) =>
   *   T | Promise<T>} fn
   * @param {object} [options]
   * @returns {Promise<T>}
   */
  function retry(fn, options) {
    // Опции проверяем синхронно, до первой попытки. options — либо
    // объект, либо отсутствует; всё остальное (число, строка) — ошибка.
    const opts =
      options === undefined
        ? {}
        : typeof options === 'object' && options !== null
          ? options
          : (() => {
              validateRetryArgs(fn, /** @type {any} */ ({}));
              throw new (require('./errors.js').RetryConfigError)(
                'retry: options must be an object',
              );
            })();
    validateRetryArgs(fn, /** @type {Record<string, unknown>} */ (opts));

    // Опции в порядке — дальше только асинхронная часть. Сам retry()
    // после этой точки синхронно уже не бросает: любой исход приходит
    // через промис.
    return runRetry(
      fn,
      /** @type {Record<string, unknown>} */ (opts),
      timeSource,
      randomSource,
    );
  }

  return retry;
}

// Асинхронное исполнение. Возвращает промис и синхронно не бросает.
/**
 * @param {Function} fn
 * @param {Record<string, unknown>} opts
 * @param {import('./time-source.js').TimeSource} timeSource
 * @param {import('./random-source.js').RandomSource} randomSource
 * @returns {Promise<any>}
 */
async function runRetry(fn, opts, timeSource, randomSource) {
  const attempts =
    opts.attempts !== undefined
      ? /** @type {number} */ (opts.attempts)
      : DEFAULT_ATTEMPTS;
  const maxErrorHistory =
    opts.maxErrorHistory !== undefined
      ? /** @type {number} */ (opts.maxErrorHistory)
      : DEFAULT_MAX_ERROR_HISTORY;
  const backoffSpec =
    opts.backoff !== undefined ? opts.backoff : DEFAULT_BACKOFF;
  const jitterEnabled = opts.jitter !== false; // по умолчанию включён
  const retryIf = /** @type {Function|undefined} */ (opts.retryIf);
  const onRetry = /** @type {Function|undefined} */ (opts.onRetry);
  const signal = /** @type {AbortSignal|undefined} */ (opts.signal);

  // Сигнал уже отменён на входе — выходим сразу, fn даже не вызываем.
  if (signal && signal.aborted) {
    throw makeCancellationError(signal);
  }

  const history = new ErrorHistory(maxErrorHistory);
  const startTime = timeSource.now();
  let appliedDelay = 0; // пауза перед текущей попыткой; перед первой — 0

  for (let n = 1; n <= attempts; n++) {
    // --- Попытка n ---
    const ctx = { attempt: n, signal };
    let value;
    let failed = false;
    let liveError;

    // Промис самой операции.
    const attemptPromise = (async () => fn(ctx))();

    // Пока операция в полёте, может прийти отмена. Тогда retry() должен
    // завершиться сразу, не дожидаясь, пока fn доиграет. Поэтому ждём
    // не саму операцию, а её гонку с отменой.
    let cancelledDuringAttempt = false;
    try {
      value = await raceAttemptVsAbort(attemptPromise, signal);
    } catch (err) {
      if (err && err.__retrySmartCancelled === true) {
        // Особый случай: победила отмена, операция ещё не завершилась.
        cancelledDuringAttempt = true;
      } else {
        failed = true;
        liveError = err;
      }
    }

    if (cancelledDuringAttempt) {
      // Операция продолжает доигрывать «осиротевшей» — глушим её
      // возможный поздний reject и выходим с ошибкой отмены.
      silence(attemptPromise);
      throw makeCancellationError(/** @type {AbortSignal} */ (signal));
    }

    if (!failed) {
      // Успех. Накопленная история прошлых провалов больше не нужна —
      // просто возвращаем результат.
      return value;
    }

    // --- Провал попытки n ---
    // Снимок ошибки кладём в историю.
    const snap = toSnapshot(liveError, n, appliedDelay);
    history.push(snap);

    // Решаем, будет ли ещё попытка.
    let willRetry;
    if (n >= attempts) {
      // Попытки исчерпаны. retryIf тут не зовём — его ответ ничего бы
      // не изменил.
      willRetry = false;
    } else if (retryIf) {
      // Есть предикат — спрашиваем его. Если предикат сам упадёт,
      // трактуем это осторожно, как «не повторять».
      let predicateResult;
      try {
        predicateResult = retryIf(liveError, ctx);
      } catch {
        predicateResult = false;
      }
      willRetry = Boolean(predicateResult);
    } else {
      // Предиката нет — по умолчанию повторяем.
      willRetry = true;
    }

    // Пауза перед следующей попыткой. Считаем заранее: значение нужно
    // ещё и для объекта, который получит onRetry.
    let nextDelay = 0;
    if (willRetry) {
      nextDelay = computeDelay(
        backoffSpec,
        n + 1,
        jitterEnabled,
        randomSource.random,
      );
    }

    // Уведомляем onRetry о провале. Зовём на каждой провалившейся
    // попытке, включая последнюю, — чтобы метрики видели и финальный
    // провал. Если колбэк сам бросит, молча это проглатываем: его
    // ошибка не должна влиять на исход retry().
    if (onRetry) {
      /** @type {object} */
      const info = {
        attempt: n,
        appliedDelay,
        nextDelay,
        error: snap,
        elapsed: timeSource.now() - startTime,
        willRetry,
      };
      try {
        onRetry(info);
      } catch {
        /* ошибка колбэка не должна ничего ломать */
      }
    }

    // Повторов не будет — это окончательный провал.
    if (!willRetry) {
      throw new RetryError(history.build(), history.count);
    }

    // Ждём паузу перед следующей попыткой. Если за время паузы придёт
    // отмена — waitWithCancellation бросит ошибку отмены, и до строки
    // ниже мы уже не дойдём.
    await waitWithCancellation(nextDelay, signal, timeSource, attemptPromise);
    appliedDelay = nextDelay;
  }

  // Сюда исполнение не доходит: цикл всегда завершается либо успехом,
  // либо броском. Строка оставлена как страховка от неожиданностей.
  throw new RetryError(history.build(), history.count);
}

// Подождать заданную паузу, но прерваться, если придёт отмена.
// Таймер гарантированно снимается на любом исходе — и при штатном
// истечении, и при отмене, — чтобы не оставлять висящих таймеров.
/**
 * @param {number} delayMs
 * @param {AbortSignal|undefined} signal
 * @param {import('./time-source.js').TimeSource} timeSource
 * @param {Promise<unknown>} prevAttemptPromise - промис уже завершившейся
 *   попытки; сейчас не используется, оставлен как задел.
 * @returns {Promise<void>}
 */
function waitWithCancellation(delayMs, signal, timeSource, prevAttemptPromise) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timerHandle;

    // Завершить ожидание ровно один раз: снять таймер, отписаться от
    // сигнала, выполнить итоговое действие.
    /** @param {() => void} action */
    const finishOnce = (action) => {
      if (settled) return;
      settled = true;
      if (timerHandle !== undefined) {
        timeSource.clearTimer(timerHandle);
        timerHandle = undefined;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      action();
    };

    // Пришла отмена во время паузы — прерываем ожидание.
    const onAbort = () => {
      finishOnce(() =>
        reject(makeCancellationError(/** @type {AbortSignal} */ (signal))),
      );
    };

    // Сигнал мог отмениться ещё до того, как мы повесили слушатель.
    if (signal && signal.aborted) {
      finishOnce(() =>
        reject(makeCancellationError(/** @type {AbortSignal} */ (signal))),
      );
      return;
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timerHandle = timeSource.setTimer(() => {
      finishOnce(() => resolve());
    }, delayMs);
  });
}

// Гонка «операция против отмены». Кто разрешился первым — тот и
// определяет исход:
//  - операция завершилась (успехом или ошибкой) раньше — отдаём её
//    результат, отмену игнорируем;
//  - отмена пришла раньше, а операция ещё в полёте — бросаем особый
//    маркер { __retrySmartCancelled: true }, по которому вызывающий
//    код понимает, что это была именно отмена.
//
// Тонкий момент. «Операция уже разрешилась» — это про состояние
// промиса, а не про то, чей колбэк выполнится первым. Колбэки .then
// и обработчик abort стоят в разных очередях, и угадать их порядок
// нельзя. Поэтому состояние операции держим в отдельном объекте op,
// который её собственные .then обновляют синхронно.
/**
 * @param {Promise<unknown>} attemptPromise
 * @param {AbortSignal|undefined} signal
 * @returns {Promise<unknown>}
 */
function raceAttemptVsAbort(attemptPromise, signal) {
  // Нет сигнала — и гонки нет, просто ждём операцию.
  if (!signal) {
    return attemptPromise;
  }

  // Состояние операции, заполняется её же .then-колбэками.
  /** @type {{done:boolean, ok:boolean, value:unknown, error:unknown}} */
  const op = { done: false, ok: false, value: undefined, error: undefined };

  attemptPromise.then(
    (v) => {
      op.done = true;
      op.ok = true;
      op.value = v;
    },
    (e) => {
      op.done = true;
      op.ok = false;
      op.error = e;
    },
  );

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };

    // Завершить гонку исходом операции.
    const settleFromOp = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (op.ok) resolve(op.value);
      else reject(op.error);
    };

    // Завершить гонку отменой — бросив маркер отмены.
    const settleCancelled = () => {
      if (settled) return;
      settled = true;
      cleanup();
      const marker = new Error('cancelled during attempt');
      /** @type {any} */ (marker).__retrySmartCancelled = true;
      reject(marker);
    };

    const onAbort = () => {
      if (settled) return;
      // Операция к моменту отмены уже завершилась — её исход важнее.
      if (op.done) {
        settleFromOp();
        return;
      }
      // Операция могла завершиться синхронно прямо перед abort(), но
      // её .then ещё не отработали — это микрозадачи. Сколько именно
      // микрозадач нужно «прокрутить», заранее неизвестно. Поэтому
      // устраиваем честный арбитраж: микрозадачи против макрозадачи.
      //  - ждём операцию через .then (микрозадача): если она уже
      //    завершена, этот колбэк сработает раньше любой макрозадачи;
      //  - параллельно ставим решение об отмене в setTimeout(0)
      //    (макрозадача): она выполнится строго после всех ожидающих
      //    микрозадач. Реально летящая операция к тому моменту не
      //    завершится — и победит отмена.
      let decided = false;
      attemptPromise.then(
        () => {
          if (settled || decided) return;
          decided = true;
          settleFromOp();
        },
        () => {
          if (settled || decided) return;
          decided = true;
          settleFromOp();
        },
      );
      // Этот таймер обязан довести арбитраж до конца, поэтому его не
      // unref-им. Живёт он лишь до ближайшего тика — на удержание
      // процесса это не влияет.
      setTimeout(() => {
        if (settled || decided) return;
        decided = true;
        settleCancelled();
      }, 0);
    };

    // Операция завершилась — её исход побеждает. Даже если отмена
    // придёт следом, settled уже выставлен и она ничего не изменит.
    attemptPromise.then(
      (v) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(v);
      },
      (e) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(e);
      },
    );

    // Сигнал мог отмениться ещё до подписки на событие.
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

module.exports = { createRetry, makeCancellationError, silence };
