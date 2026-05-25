// retry-smart — тесты: валидация конфигурации

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { retry, RetryError, RetryConfigError } = require('../src/index.js');

test('C1: fn не функция -> синхронный RetryConfigError', () => {
  assert.throws(
    () => retry(/** @type {any} */ (123)),
    (err) => err instanceof RetryConfigError,
  );
});

test('C2: attempts:0 -> синхронный RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { attempts: 0 }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C3: attempts:-1 -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { attempts: -1 }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C4: attempts:2.5 -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { attempts: 2.5 }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C5: attempts:NaN -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { attempts: NaN }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C6: backoff.type невалидный -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { backoff: /** @type {any} */ ({ type: 'cubic' }) }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C7: backoff.base отрицательный -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { backoff: { type: 'linear', base: -100 } }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C8: maxErrorHistory:0 -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { maxErrorHistory: 0 }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C9: retryIf не функция -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { retryIf: /** @type {any} */ ('yes') }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C10: signal не AbortSignal -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { signal: /** @type {any} */ ({}) }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C11: RetryConfigError не является RetryError', () => {
  let caught;
  try {
    retry(/** @type {any} */ (null));
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof RetryConfigError);
  assert.ok(!(caught instanceof RetryError));
});

test('C12: attempts:1 валидно — не бросает', () => {
  assert.doesNotThrow(() => retry(() => 1, { attempts: 1 }));
});

test('C13: attempts:Infinity -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { attempts: Infinity }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C14: backoff как функция (BackoffFn) — не бросает на валидации', () => {
  assert.doesNotThrow(() => retry(() => 1, { backoff: () => 100 }));
});

test('C-extra: невалидные jitter и onRetry -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { jitter: /** @type {any} */ ('yes') }),
    (err) => err instanceof RetryConfigError,
  );
  assert.throws(
    () => retry(() => 1, { onRetry: /** @type {any} */ (42) }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C-extra: backoff не объект и не функция -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { backoff: /** @type {any} */ ('exponential') }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C-extra: backoff.max отрицательный -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, { backoff: { type: 'exponential', max: -5 } }),
    (err) => err instanceof RetryConfigError,
  );
});

test('C-extra: options не объект -> RetryConfigError', () => {
  assert.throws(
    () => retry(() => 1, /** @type {any} */ ('opts')),
    (err) => err instanceof RetryConfigError,
  );
});
