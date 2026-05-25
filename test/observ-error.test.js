// retry-smart — тесты: наблюдаемость (O1-O7) и RetryError/история
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { retry, CircuitBreaker, RetryError } = require('../src/index.js');

const fast = { type: 'fixed', base: 1 };

// Наблюдаемость (O)

test('O1: onRetry бросает -> исход retry() не изменён', async () => {
  await assert.rejects(
    () =>
      retry(
        () => {
          throw new Error('op');
        },
        {
          attempts: 2,
          backoff: fast,
          onRetry: () => {
            throw new Error('onRetry throws');
          },
        },
      ),
    (err) => err instanceof RetryError,
  );
});

test('O2: onStateChange бросает -> переход состоялся', async () => {
  const b = new CircuitBreaker({
    failureThreshold: 1,
    onStateChange: () => {
      throw new Error('onStateChange throws');
    },
  });
  try {
    await b.run(() => {
      throw new Error('fail');
    });
  } catch {
    /* ничего */
  }
  assert.strictEqual(b.state, 'open');
});

test('O3: onRetry не вызывается при успехе с первой попытки', async () => {
  let calls = 0;
  await retry(() => 'ok', {
    onRetry: () => {
      calls += 1;
    },
  });
  assert.strictEqual(calls, 0);
});

test('O4/O5: onRetry на каждой попытке; willRetry корректен', async () => {
  const infos = [];
  await assert.rejects(
    () =>
      retry(
        () => {
          throw new Error('f');
        },
        {
          attempts: 3,
          backoff: fast,
          onRetry: (info) => infos.push(info),
        },
      ),
    () => true,
  );
  assert.strictEqual(infos.length, 3);
  assert.strictEqual(infos[0].willRetry, true);
  assert.strictEqual(infos[1].willRetry, true);
  assert.strictEqual(infos[2].willRetry, false);
  assert.strictEqual(infos[2].nextDelay, 0);
});

test('O6: elapsed — неотрицательное число', async () => {
  const infos = [];
  await assert.rejects(
    () =>
      retry(
        () => {
          throw new Error('f');
        },
        { attempts: 2, backoff: fast, onRetry: (info) => infos.push(info) },
      ),
    () => true,
  );
  for (const info of infos) {
    assert.ok(typeof info.elapsed === 'number' && info.elapsed >= 0);
  }
});

test('O7: порядок — onRetry получает уже посчитанный willRetry', async () => {
  // Косвенно: на не-последней попытке willRetry===true, на последней false.
  const seq = [];
  await assert.rejects(
    () =>
      retry(
        () => {
          throw new Error('f');
        },
        {
          attempts: 2,
          backoff: fast,
          retryIf: () => true,
          onRetry: (info) => seq.push(info.willRetry),
        },
      ),
    () => true,
  );
  assert.deepStrictEqual(seq, [true, false]);
});

// RetryError и история (E) 

test('E1/E2: errors упорядочены; lastError === последний элемент', async () => {
  let caught;
  try {
    await retry(
      (ctx) => {
        const e = new Error('err' + ctx.attempt);
        throw e;
      },
      { attempts: 3, backoff: fast },
    );
  } catch (e) {
    caught = e;
  }
  assert.strictEqual(caught.errors[0].attempt, 1);
  assert.strictEqual(caught.errors[1].attempt, 2);
  assert.strictEqual(caught.errors[2].attempt, 3);
  assert.strictEqual(caught.lastError, caught.errors[caught.errors.length - 1]);
});

test('E3: усечение — длина maxErrorHistory, маркер, attempts истинный', async () => {
  let caught;
  try {
    await retry(() => { throw new Error('x'); }, {
      attempts: 200,
      maxErrorHistory: 100,
      backoff: fast,
    });
  } catch (e) {
    caught = e;
  }
  assert.strictEqual(caught.errors.length, 100);
  assert.strictEqual(caught.errors[1].name, 'RetrySmartTruncationMarker');
  assert.strictEqual(caught.attempts, 200);
  assert.strictEqual(caught.lastError.attempt, 200);
});

test('E4: RetryError не держит ссылок на fn/signal/options', async () => {
  let caught;
  try {
    await retry(() => { throw new Error('x'); }, { attempts: 1 });
  } catch (e) {
    caught = e;
  }
  assert.ok(!('fn' in caught));
  assert.ok(!('signal' in caught));
  assert.ok(!('options' in caught));
});

test('E5: RetryError.name === "RetryError"', async () => {
  let caught;
  try {
    await retry(() => { throw new Error('x'); }, { attempts: 1 });
  } catch (e) {
    caught = e;
  }
  assert.strictEqual(caught.name, 'RetryError');
});

test('E6: RetryError instanceof AggregateError', async () => {
  let caught;
  try {
    await retry(() => { throw new Error('x'); }, { attempts: 1 });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof AggregateError);
});

test('E10: errors доступно как родное поле AggregateError', async () => {
  let caught;
  try {
    await retry(() => { throw new Error('x'); }, { attempts: 1 });
  } catch (e) {
    caught = e;
  }
  assert.ok(Array.isArray(caught.errors));
});

test('снимок ошибки нормализован — code сохранён, cause не держится', async () => {
  let caught;
  try {
    await retry(
      () => {
        const e = new Error('with-code');
        e.code = 'ECODE';
        e.cause = new Error('inner cause');
        throw e;
      },
      { attempts: 1 },
    );
  } catch (e) {
    caught = e;
  }
  assert.strictEqual(caught.errors[0].code, 'ECODE');
  assert.ok(!('cause' in caught.errors[0]));
});
