'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { httpRetryIf, retry } = require('../src/index.js');

const ctx = { attempt: 1, signal: undefined };
const fast = { type: 'fixed', base: 1 };

test('H1: status 503 -> true', () => {
  assert.strictEqual(httpRetryIf()({ status: 503 }, ctx), true);
});

test('H2: status 404 -> false', () => {
  assert.strictEqual(httpRetryIf()({ status: 404 }, ctx), false);
});

test('H3: status 429 -> true', () => {
  assert.strictEqual(httpRetryIf()({ status: 429 }, ctx), true);
});

test('H4: сетевая ошибка без статуса (ECONNRESET) -> true', () => {
  assert.strictEqual(httpRetryIf()({ code: 'ECONNRESET' }, ctx), true);
});

test('H5: без статуса, retryNetworkErrors:false -> false', () => {
  const p = httpRetryIf({ retryNetworkErrors: false });
  assert.strictEqual(p({ code: 'ECONNRESET' }, ctx), false);
});

test('H6: response.status 502 (форма axios) -> true', () => {
  assert.strictEqual(httpRetryIf()({ response: { status: 502 } }, ctx), true);
});

test('H7: кастомный retryStatuses [503], status 500 -> false', () => {
  const p = httpRetryIf({ retryStatuses: [503] });
  assert.strictEqual(p({ status: 500 }, ctx), false);
});

test('H10: statusCode 503 (альтернативное имя поля) -> true', () => {
  assert.strictEqual(httpRetryIf()({ statusCode: 503 }, ctx), true);
});

test('H8: httpRetryIf как retryIf — 503 повторяется, 404 нет', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          const e = new Error('server');
          e.status = 503;
          throw e;
        },
        { retryIf: httpRetryIf(), attempts: 3, backoff: fast },
      ),
    () => true,
  );
  assert.strictEqual(calls, 3);

  calls = 0;
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          const e = new Error('notfound');
          e.status = 404;
          throw e;
        },
        { retryIf: httpRetryIf(), attempts: 3, backoff: fast },
      ),
    () => true,
  );
  assert.strictEqual(calls, 1);
});
