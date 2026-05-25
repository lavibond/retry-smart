// Circuit breaker.
//
// Брейкер бережёт сбойный сервис от шквала запросов. У него три
// состояния:
//   closed    — всё в порядке, вызовы проходят; считаем провалы подряд;
//   open      — провалов накопилось слишком много; вызовы сразу
//                отклоняются, сервис не трогаем вовсе;
//   half-open — пауза прошла, пробуем один контрольный запрос; по его
//                исходу либо закрываемся обратно, либо снова размыкаемся.
//
// Класс создаётся фабрикой — чтобы в тестах подставить поддельные часы.

'use strict';

const { CircuitOpenError } = require('./errors.js');
const { validateBreakerOptions, validateRunArgs } = require('./validate.js');
const { realTimeSource } = require('./time-source.js');
const { makeCancellationError, silence } = require('./retry-core.js');

const DEFAULT_FAILURE_THRESHOLD = 5;
const DEFAULT_RESET_TIMEOUT = 60000;
const DEFAULT_SUCCESS_THRESHOLD = 1;

// Собрать класс CircuitBreaker с конкретным окружением (часы).
// По умолчанию — настоящие часы; тест передаёт свои.
/**
 * @param {object} [env]
 * @param {import('./time-source.js').TimeSource} [env.timeSource]
 */
function createCircuitBreaker(env) {
  const timeSource = (env && env.timeSource) || realTimeSource;

  // Брейкер — долгоживущий объект: его заводят один раз на защищаемый
  // ресурс и переиспользуют между вызовами. Всё состояние лежит на
  // экземпляре, ничего общего на уровне модуля нет.
  class CircuitBreaker {
    /** @param {object} [options] */
    constructor(options) {
      const opts =
        options === undefined
          ? {}
          : typeof options === 'object' && options !== null
            ? options
            : (() => {
                throw new (require('./errors.js').RetryConfigError)(
                  'CircuitBreaker: options must be an object',
                );
              })();
      // Опции проверяем сразу, в конструкторе.
      validateBreakerOptions(/** @type {Record<string,unknown>} */ (opts));

      const o = /** @type {Record<string, unknown>} */ (opts);
      // Сколько провалов подряд размыкают брейкер.
      /** @type {number} */
      this._failureThreshold =
        o.failureThreshold !== undefined
          ? /** @type {number} */ (o.failureThreshold)
          : DEFAULT_FAILURE_THRESHOLD;
      // Сколько ждать в open, прежде чем дать пробный запрос.
      /** @type {number} */
      this._resetTimeout =
        o.resetTimeout !== undefined
          ? /** @type {number} */ (o.resetTimeout)
          : DEFAULT_RESET_TIMEOUT;
      // Сколько успешных пробных нужно, чтобы закрыться обратно.
      /** @type {number} */
      this._successThreshold =
        o.successThreshold !== undefined
          ? /** @type {number} */ (o.successThreshold)
          : DEFAULT_SUCCESS_THRESHOLD;
      // Необязательный предикат: считать ли конкретную ошибку провалом.
      /** @type {Function|undefined} */
      this._isFailure = /** @type {Function|undefined} */ (o.isFailure);
      // Необязательный колбэк смены состояния.
      /** @type {Function|undefined} */
      this._onStateChange = /** @type {Function|undefined} */ (
        o.onStateChange
      );

      // --- Изменяемое состояние экземпляра ---
      /** @type {'closed'|'open'|'half-open'} */
      this._state = 'closed';
      // Провалы подряд в closed.
      /** @type {number} */
      this._failureCount = 0;
      // Успешные пробные подряд в half-open.
      /** @type {number} */
      this._probeSuccessCount = 0;
      // Когда вошли в текущее состояние — по этим часам считаем паузу.
      /** @type {number} */
      this._stateEnteredAt = timeSource.now();
      // В half-open пропускаем ровно один пробный; этот флаг сторожит,
      // чтобы второй пробный не проскочил, пока первый ещё в полёте.
      /** @type {boolean} */
      this._probeInFlight = false;
    }

    /** @returns {'closed'|'open'|'half-open'} текущее состояние (только чтение) */
    get state() {
      // Переход open -> half-open ленивый: он происходит не по таймеру,
      // а при первом вызове run() после того, как пауза истекла. Значит
      // и здесь, в геттере, перехода не делаем — просто отдаём текущее
      // значение. Пока run() не пришёл, состояние честно остаётся 'open'.
      return this._state;
    }

    // Сменить состояние и уведомить onStateChange.
    /**
     * @param {'closed'|'open'|'half-open'} to
     * @param {'threshold'|'probe-success'|'probe-failure'|'reset-timeout'} reason
     */
    _transition(to, reason) {
      const from = this._state;
      const now = timeSource.now();
      const elapsed = now - this._stateEnteredAt;
      // Состояние меняем до вызова колбэка — чтобы внутри колбэка
      // breaker.state уже показывал новое значение.
      this._state = to;
      this._stateEnteredAt = now;
      if (this._onStateChange) {
        const info = {
          failureCount: this._failureCount,
          reason,
          elapsed,
        };
        try {
          this._onStateChange(from, to, info);
        } catch {
          /* ошибка колбэка не должна ломать брейкер */
        }
      }
    }

    /**
     * Выполнить операцию под защитой брейкера.
     * @template T
     * @param {(ctx:{attempt:number,signal:AbortSignal|undefined}) =>
     *   T|Promise<T>} fn
     * @param {object} [runOptions]
     * @returns {Promise<T>}
     */
    run(fn, runOptions) {
      // Аргументы проверяем синхронно.
      const ro =
        runOptions === undefined
          ? {}
          : typeof runOptions === 'object' && runOptions !== null
            ? runOptions
            : (() => {
                throw new (require('./errors.js').RetryConfigError)(
                  'CircuitBreaker.run: runOptions must be an object',
                );
              })();
      validateRunArgs(fn, /** @type {Record<string,unknown>} */ (ro));

      // Дальше — асинхронная часть.
      return this._runAsync(
        fn,
        /** @type {AbortSignal|undefined} */ (
          /** @type {Record<string,unknown>} */ (ro).signal
        ),
      );
    }

    /**
     * @param {Function} fn
     * @param {AbortSignal|undefined} signal
     * @returns {Promise<any>}
     */
    async _runAsync(fn, signal) {
      // Сигнал уже отменён на входе — выходим сразу. Операцию не зовём,
      // состояние брейкера не трогаем: отмена вызова — это не сбой
      // сервиса.
      if (signal && signal.aborted) {
        throw makeCancellationError(signal);
      }

      // Брейкер разомкнут. Проверяем, не пора ли дать пробный запрос.
      if (this._state === 'open') {
        const elapsedInOpen = timeSource.now() - this._stateEnteredAt;
        if (elapsedInOpen >= this._resetTimeout) {
          // Пауза вышла — переходим в half-open, и текущий вызов
          // становится тем самым пробным запросом (исполнение ниже).
          this._transition('half-open', 'reset-timeout');
        } else {
          // Пауза ещё идёт — отклоняем вызов, сервис не трогаем.
          throw new CircuitOpenError();
        }
      }

      // half-open: пропускаем ровно один пробный запрос.
      if (this._state === 'half-open') {
        if (this._probeInFlight) {
          // Пробный уже выполняется — остальные вызовы отклоняем,
          // как в open.
          throw new CircuitOpenError();
        }
        // Этот вызов и есть пробный.
        this._probeInFlight = true;
        try {
          return await this._executeProbe(fn, signal);
        } finally {
          // Флаг снимаем при любом исходе — иначе half-open «заклинит».
          this._probeInFlight = false;
        }
      }

      // closed: обычное исполнение.
      return this._executeClosed(fn, signal);
    }

    // Исполнение в состоянии closed.
    /**
     * @param {Function} fn
     * @param {AbortSignal|undefined} signal
     * @returns {Promise<any>}
     */
    async _executeClosed(fn, signal) {
      const ctx = { attempt: 1, signal };
      const outcome = await this._invoke(fn, ctx, signal);

      if (outcome.cancelled) {
        // Отмена — не провал сервиса; состояние не меняем.
        throw outcome.error;
      }

      if (outcome.ok) {
        // Успех обнуляет серию провалов.
        this._failureCount = 0;
        return outcome.value;
      }

      // Операция упала. Спрашиваем предикат, считать ли это провалом
      // именно сервиса.
      const isFail = this._classifyFailure(outcome.error, ctx);
      if (isFail) {
        this._failureCount += 1;
        if (this._failureCount >= this._failureThreshold) {
          // Провалов набралось достаточно — размыкаемся.
          this._transition('open', 'threshold');
        }
      } else {
        // Ошибка есть, но сервис в порядке (например, 404) — серию
        // провалов обнуляем.
        this._failureCount = 0;
      }
      // Саму ошибку в любом случае отдаём наружу как есть.
      throw outcome.error;
    }

    // Исполнение пробного запроса в состоянии half-open.
    /**
     * @param {Function} fn
     * @param {AbortSignal|undefined} signal
     * @returns {Promise<any>}
     */
    async _executeProbe(fn, signal) {
      const ctx = { attempt: 1, signal };
      const outcome = await this._invoke(fn, ctx, signal);

      if (outcome.cancelled) {
        // Пробный отменили — он не считается ни успехом, ни провалом.
        // Остаёмся в half-open: следующий run() станет новым пробным.
        throw outcome.error;
      }

      // Удался ли пробный. Успех операции — да. Ошибка — смотрим на
      // предикат: если он говорит «это не провал сервиса», пробный
      // тоже считаем удачным (сервис ведь ответил).
      let probeSucceeded;
      if (outcome.ok) {
        probeSucceeded = true;
      } else {
        const isFail = this._classifyFailure(outcome.error, ctx);
        probeSucceeded = !isFail;
      }

      if (probeSucceeded) {
        this._probeSuccessCount += 1;
        if (this._probeSuccessCount >= this._successThreshold) {
          // Достаточно удачных пробных — закрываемся, счётчики сбрасываем.
          this._failureCount = 0;
          this._probeSuccessCount = 0;
          this._transition('closed', 'probe-success');
        }
      } else {
        // Пробный провалился — сервис ещё не здоров, снова размыкаемся.
        this._probeSuccessCount = 0;
        this._transition('open', 'probe-failure');
      }

      // Исход пробного отдаём вызывающему как есть.
      if (outcome.ok) return outcome.value;
      throw outcome.error;
    }

    // Вызвать fn и привести исход к единому виду. Не бросает сама —
    // возвращает объект-исход. Поле cancelled означает, что вызов
    // прервали отменой раньше, чем операция завершилась.
    /**
     * @param {Function} fn
     * @param {object} ctx
     * @param {AbortSignal|undefined} signal
     * @returns {Promise<{ok:boolean,value?:any,error?:any,cancelled:boolean}>}
     */
    async _invoke(fn, ctx, signal) {
      const attemptPromise = (async () => fn(ctx))();

      // Без сигнала всё просто: дождались операцию — вернули исход.
      if (!signal) {
        try {
          const value = await attemptPromise;
          return { ok: true, value, cancelled: false };
        } catch (error) {
          return { ok: false, error, cancelled: false };
        }
      }

      // С сигналом — та же гонка «операция против отмены», что и в
      // retry(): состояние операции держим в op, его обновляют её
      // собственные .then-колбэки.
      /** @type {{done:boolean,ok:boolean,value:any,error:any}} */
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

      const raceResult = await new Promise((resolve) => {
        let settled = false;
        const cleanup = () => signal.removeEventListener('abort', onAbort);

        // settled выставляют ТОЛЬКО finishOp и finishCancel. Колбэки,
        // которые их вызывают, флаг не трогают — иначе finishOp увидел
        // бы settled === true и вышел бы, не вызвав resolve.
        const finishOp = () => {
          if (settled) return;
          settled = true;
          cleanup();
          if (op.ok) resolve({ ok: true, value: op.value, cancelled: false });
          else resolve({ ok: false, error: op.error, cancelled: false });
        };
        const finishCancel = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ ok: false, error: undefined, cancelled: true });
        };

        // Пришла отмена. Если операция к этому моменту уже завершилась —
        // отдаём её исход. Иначе тот же арбитраж микрозадач против
        // макрозадачи: уже завершённая операция доберётся до своего
        // .then раньше, чем сработает setTimeout(0); реально летящая —
        // нет, и тогда фиксируем отмену.
        function onAbort() {
          if (settled) return;
          if (op.done) {
            finishOp();
            return;
          }
          let decided = false;
          attemptPromise.then(
            () => {
              if (decided) return;
              decided = true;
              finishOp();
            },
            () => {
              if (decided) return;
              decided = true;
              finishOp();
            },
          );
          setTimeout(() => {
            if (decided) return;
            decided = true;
            finishCancel();
          }, 0);
        }

        // Операция завершилась — её исход побеждает.
        attemptPromise.then(
          () => finishOp(),
          () => finishOp(),
        );

        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      });

      if (raceResult.cancelled) {
        // Операция осталась «осиротевшей» и доигрывает — глушим её
        // возможный поздний reject, чтобы не словить unhandled rejection.
        silence(attemptPromise);
        return {
          ok: false,
          error: makeCancellationError(signal),
          cancelled: true,
        };
      }
      return raceResult;
    }

    // Спросить предикат isFailure, считать ли ошибку провалом сервиса.
    // Предиката нет — по умолчанию любая ошибка провал. Предикат сам
    // упал — на всякий случай тоже считаем провалом: лучше лишний раз
    // поберечь сервис, чем пропустить настоящий сбой.
    /**
     * @param {unknown} error - живая ошибка операции.
     * @param {object} ctx
     * @returns {boolean}
     */
    _classifyFailure(error, ctx) {
      if (!this._isFailure) {
        return true;
      }
      try {
        return Boolean(this._isFailure(error, ctx));
      } catch {
        return true;
      }
    }
  }

  return CircuitBreaker;
}

module.exports = { createCircuitBreaker };
