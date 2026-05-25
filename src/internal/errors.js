// Классы ошибок пакета.

'use strict';

/**
 * @typedef {object} ErrorSnapshot
 * Лёгкий снимок ошибки одной попытки. Хранит только примитивы — без
 * ссылок на исходный объект ошибки, Response, сокеты и т.п. Благодаря
 * этому история не удерживает в памяти тяжёлые объекты.
 * @property {string} name
 * @property {string} message
 * @property {string} [code]
 * @property {number} [status]
 * @property {number} attempt - номер попытки (с 1); 0 у маркера усечения.
 * @property {number} appliedDelay - пауза перед этой попыткой, мс.
 */

// Ошибка, которой завершается retry() после исчерпания всех попыток.
// Наследует AggregateError, поэтому стандартное поле .errors доступно
// как обычно. name зафиксирован строкой — на него можно безопасно
// проверять в catch.
class RetryError extends AggregateError {
  /**
   * @param {ErrorSnapshot[]} snapshots - история попыток, от старых к новым.
   * @param {number} attempts - сколько попыток реально было сделано.
   */
  constructor(snapshots, attempts) {
    const last = snapshots[snapshots.length - 1];
    const message =
      `retry failed after ${attempts} attempt(s); ` +
      `last error: ${last ? last.name + ': ' + last.message : 'unknown'}`;
    super(snapshots, message);
    /** @type {'RetryError'} */
    this.name = 'RetryError';
    // Вся история попыток (при очень большом числе попыток — усечённая).
    /** @type {ErrorSnapshot[]} */
    this.errors = snapshots;
    // Истинное число попыток — может быть больше длины errors при усечении.
    /** @type {number} */
    this.attempts = attempts;
    // Быстрый доступ к самой свежей ошибке, без обращения к концу массива.
    /** @type {ErrorSnapshot} */
    this.lastError = last;
  }
}

// Ошибка неправильного вызова: переданы недопустимые опции или fn —
// это не функция. Бросается синхронно, ещё до первой попытки, и не
// повторяется: чинить нужно сам код вызова, а не ждать другого исхода.
class RetryConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    /** @type {'RetryConfigError'} */
    this.name = 'RetryConfigError';
  }
}

// Ошибка, которой circuit breaker отклоняет вызов, пока он «разомкнут».
// Операция при этом не выполняется вовсе — брейкер бережёт сбойный
// сервис от лишней нагрузки.
class CircuitOpenError extends Error {
  /** @param {string} [message] */
  constructor(message) {
    super(message || 'circuit breaker is open; call rejected');
    /** @type {'CircuitOpenError'} */
    this.name = 'CircuitOpenError';
  }
}

module.exports = { RetryError, RetryConfigError, CircuitOpenError };
