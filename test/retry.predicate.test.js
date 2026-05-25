// retry-smart — тесты: backoff (выборка) и предикат retryIf (P1-P7).
// проверка через публичный retry().

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { retry, RetryError } = require('../src/index.js');

const fast = { type: 'fixed', base: 1 };

class MyError extends Error {
  constructor(m) {
    super(m);
    this.name = 'MyError';
  }
}

test('B7/B10: BackoffFn используется; бросок BackoffFn не ломает retry', async () => {
  let calls = 0;
  // BackoffFn бросает — задержка трактуется как 0, попытки продолжаются.
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          throw new Error('op fail');
        },
        {
          attempts: 3,
          backoff: () => {
            throw new Error('backoff throws');
          },
        },
      ),
    (err) => err instanceof RetryError,
  );
  assert.strictEqual(calls, 3);
});

test('P1: retryIf возвращает false -> полный провал после попытки 1', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          throw new Error('x');
        },
        { attempts: 5, retryIf: () => false, backoff: fast },
      ),
    (err) => {
      assert.strictEqual(err.errors.length, 1);
      return true;
    },
  );
  assert.strictEqual(calls, 1);
});

test('P2: retryIf возвращает true -> повтор до attempts', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          throw new Error('x');
        },
        { attempts: 3, retryIf: () => true, backoff: fast },
      ),
    () => true,
  );
  assert.strictEqual(calls, 3);
});

test('P3: retryIf получает живую ошибку (instanceof работает)', async () => {
  let sawInstance = false;
  await assert.rejects(
    () =>
      retry(
        () => {
          throw new MyError('live');
        },
        {
          attempts: 2,
          backoff: fast,
          retryIf: (err) => {
            sawInstance = err instanceof MyError;
            return false;
          },
        },
      ),
    () => true,
  );
  assert.strictEqual(sawInstance, true);
});

test('P4: retryIf бросает -> false; ошибка операции остаётся в истории', async () => {
  await assert.rejects(
    () =>
      retry(
        () => {
          throw new Error('OPERATION ERROR');
        },
        {
          attempts: 3,
          backoff: fast,
          retryIf: () => {
            throw new Error('PREDICATE ERROR');
          },
        },
      ),
    (err) => {
      assert.ok(err instanceof RetryError);
      assert.strictEqual(err.errors[0].message, 'OPERATION ERROR');
      return true;
    },
  );
});

test('P5: retryIf возвращает не-булево (1) -> приводится к true', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          throw new Error('x');
        },
        { attempts: 3, retryIf: () => /** @type {any} */ (1), backoff: fast },
      ),
    () => true,
  );
  assert.strictEqual(calls, 3);
});

test('P6: retryIf не вызывается на последней попытке', async () => {
  let predCalls = 0;
  await assert.rejects(
    () =>
      retry(
        () => {
          throw new Error('x');
        },
        {
          attempts: 3,
          backoff: fast,
          retryIf: () => {
            predCalls += 1;
            return true;
          },
        },
      ),
    () => true,
  );
  // 3 попытки -> retryIf вызван после 1-й и 2-й, не после 3-й.
  assert.strictEqual(predCalls, 2);
});

test('P7: retryIf не вызывается при успехе', async () => {
  let predCalls = 0;
  await retry(() => 'ok', {
    retryIf: () => {
      predCalls += 1;
      return true;
    },
  });
  assert.strictEqual(predCalls, 0);
});
