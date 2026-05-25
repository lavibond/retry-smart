// Проверка опций, переданных в retry() и CircuitBreaker.
//
// Вся проверка синхронная и строгая: при плохой опции сразу бросаем
// RetryConfigError, ещё до первой попытки. Молчаливо «чинить» неверное
// значение нельзя — это скрыло бы ошибку в коде вызова.

'use strict';

const { RetryConfigError } = require('./errors.js');

// Целое число не меньше min.
/**
 * @param {unknown} v
 * @param {number} min
 * @returns {boolean}
 */
function isIntAtLeast(v, min) {
  return typeof v === 'number' && Number.isInteger(v) && v >= min;
}

// Конечное число не меньше нуля (NaN и Infinity не проходят).
/**
 * @param {unknown} v
 * @returns {boolean}
 */
function isFiniteNonNeg(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

// Похоже ли значение на AbortSignal. Проверяем по «утиному типу» —
// наличию aborted и addEventListener, — а не через instanceof: так
// работает и с полифиллами, и в разных средах.
/**
 * @param {unknown} v
 * @returns {boolean}
 */
function isAbortSignalLike(v) {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (/** @type {Record<string, unknown>} */ (v).aborted) ===
      'boolean' &&
    typeof (/** @type {Record<string, unknown>} */ (v).addEventListener) ===
      'function'
  );
}

// Проверить аргументы retry(). Бросает RetryConfigError при первой же
// найденной проблеме.
/**
 * @param {unknown} fn
 * @param {Record<string, unknown>} options - уже точно объект.
 */
function validateRetryArgs(fn, options) {
  if (typeof fn !== 'function') {
    throw new RetryConfigError('retry: fn must be a function');
  }

  if (options.attempts !== undefined && !isIntAtLeast(options.attempts, 1)) {
    throw new RetryConfigError(
      'retry: options.attempts must be an integer >= 1',
    );
  }

  if (
    options.maxErrorHistory !== undefined &&
    !isIntAtLeast(options.maxErrorHistory, 1)
  ) {
    throw new RetryConfigError(
      'retry: options.maxErrorHistory must be an integer >= 1',
    );
  }

  if (options.jitter !== undefined && typeof options.jitter !== 'boolean') {
    throw new RetryConfigError('retry: options.jitter must be a boolean');
  }

  if (options.retryIf !== undefined && typeof options.retryIf !== 'function') {
    throw new RetryConfigError('retry: options.retryIf must be a function');
  }

  if (options.onRetry !== undefined && typeof options.onRetry !== 'function') {
    throw new RetryConfigError('retry: options.onRetry must be a function');
  }

  if (options.signal !== undefined && !isAbortSignalLike(options.signal)) {
    throw new RetryConfigError('retry: options.signal must be an AbortSignal');
  }

  if (options.backoff !== undefined) {
    validateBackoff(options.backoff);
  }
}

// Проверить опцию backoff. Это либо объект-стратегия, либо функция.
/**
 * @param {unknown} backoff
 */
function validateBackoff(backoff) {
  // Функция — пользовательский расчёт задержки. Принимаем как есть:
  // её результат всё равно проверяется уже во время работы.
  if (typeof backoff === 'function') {
    return;
  }
  // Иначе ожидаем объект-стратегию.
  if (typeof backoff !== 'object' || backoff === null) {
    throw new RetryConfigError(
      'retry: options.backoff must be a strategy object or a function',
    );
  }
  const b = /** @type {Record<string, unknown>} */ (backoff);
  const validTypes = ['fixed', 'linear', 'exponential'];
  if (typeof b.type !== 'string' || !validTypes.includes(b.type)) {
    throw new RetryConfigError(
      "retry: backoff.type must be 'fixed', 'linear' or 'exponential'",
    );
  }
  if (b.base !== undefined && !isFiniteNonNeg(b.base)) {
    throw new RetryConfigError(
      'retry: backoff.base must be a finite number >= 0',
    );
  }
  if (b.max !== undefined && !isFiniteNonNeg(b.max)) {
    throw new RetryConfigError(
      'retry: backoff.max must be a finite number >= 0',
    );
  }
}

// Проверить опции конструктора CircuitBreaker.
/**
 * @param {Record<string, unknown>} options
 */
function validateBreakerOptions(options) {
  if (
    options.failureThreshold !== undefined &&
    !isIntAtLeast(options.failureThreshold, 1)
  ) {
    throw new RetryConfigError(
      'CircuitBreaker: failureThreshold must be an integer >= 1',
    );
  }
  if (
    options.resetTimeout !== undefined &&
    !isFiniteNonNeg(options.resetTimeout)
  ) {
    throw new RetryConfigError(
      'CircuitBreaker: resetTimeout must be a finite number >= 0',
    );
  }
  if (
    options.successThreshold !== undefined &&
    !isIntAtLeast(options.successThreshold, 1)
  ) {
    throw new RetryConfigError(
      'CircuitBreaker: successThreshold must be an integer >= 1',
    );
  }
  if (
    options.isFailure !== undefined &&
    typeof options.isFailure !== 'function'
  ) {
    throw new RetryConfigError('CircuitBreaker: isFailure must be a function');
  }
  if (
    options.onStateChange !== undefined &&
    typeof options.onStateChange !== 'function'
  ) {
    throw new RetryConfigError(
      'CircuitBreaker: onStateChange must be a function',
    );
  }
}

// Проверить аргументы CircuitBreaker.run().
/**
 * @param {unknown} fn
 * @param {Record<string, unknown>} runOptions
 */
function validateRunArgs(fn, runOptions) {
  if (typeof fn !== 'function') {
    throw new RetryConfigError('CircuitBreaker.run: fn must be a function');
  }
  if (
    runOptions.signal !== undefined &&
    !isAbortSignalLike(runOptions.signal)
  ) {
    throw new RetryConfigError(
      'CircuitBreaker.run: signal must be an AbortSignal',
    );
  }
}

module.exports = {
  validateRetryArgs,
  validateBreakerOptions,
  validateRunArgs,
  isAbortSignalLike,
};
