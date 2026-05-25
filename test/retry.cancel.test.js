
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { retry, RetryError } = require('../src/index.js');
const { deferred } = require('./helpers/deferred.js');

const fast = { type: 'fixed', base: 1 };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const drainLoop = async () => {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
};

test('A1: сигнал отменён до вызова -> reject отмены, fn не вызвана', async () => {
  let calls = 0;
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          return 'x';
        },
        { signal: ac.signal },
      ),
    (err) => err.name === 'AbortError',
  );
  assert.strictEqual(calls, 0);
});

test('A2: отмена во время задержки -> reject отмены, попыток больше нет', async () => {
  let calls = 0;
  const ac = new AbortController();
  const p = retry(
    () => {
      calls += 1;
      throw new Error('fail');
    },
    { signal: ac.signal, backoff: { type: 'fixed', base: 200 }, attempts: 5 },
  );
  await delay(50);
  ac.abort();
  await assert.rejects(() => p, (err) => err.name === 'AbortError');
  await delay(300);
  assert.strictEqual(calls, 1);
});

test('A3: отмена во время летящей fn -> reject отмены', async () => {
  const d = deferred();
  const ac = new AbortController();
  const p = retry(() => d.promise, { signal: ac.signal });
  await delay(20);
  ac.abort();
  await assert.rejects(() => p, (err) => err.name === 'AbortError');
  d.resolve('late');
  await delay(20);
});

test('A4: fn зарезолвилась, отмена следом -> resolve успехом', async () => {
  for (let i = 0; i < 20; i += 1) {
    const d = deferred();
    const ac = new AbortController();
    const p = retry(() => d.promise, { signal: ac.signal });
    d.resolve('WIN');
    ac.abort();
    const r = await p;
    assert.strictEqual(r, 'WIN');
  }
});

test('A5: последняя попытка зареджектилась, отмена следом -> RetryError', async () => {
  for (let i = 0; i < 20; i += 1) {
    const ac = new AbortController();
    const p = retry(() => Promise.reject(new Error('last fail')), {
      attempts: 1,
      signal: ac.signal,
    });
    ac.abort();
    await assert.rejects(() => p, (err) => err instanceof RetryError);
  }
});

test('A6: отмена без reason -> name AbortError', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => retry(() => 1, { signal: ac.signal }),
    (err) => err.name === 'AbortError',
  );
});

test('A7: ошибка отмены не является RetryError', async () => {
  const ac = new AbortController();
  ac.abort();
  let caught;
  try {
    await retry(() => 1, { signal: ac.signal });
  } catch (e) {
    caught = e;
  }
  assert.ok(!(caught instanceof RetryError));
});

test('A8: отмена после провала — история в ошибку отмены не входит', async () => {
  let calls = 0;
  const ac = new AbortController();
  const p = retry(
    () => {
      calls += 1;
      throw new Error('fail');
    },
    { signal: ac.signal, backoff: { type: 'fixed', base: 200 }, attempts: 5 },
  );
  await delay(50);
  ac.abort();
  let caught;
  try {
    await p;
  } catch (e) {
    caught = e;
  }
  assert.ok(!(caught instanceof RetryError));
  assert.ok(!('errors' in caught) || caught.errors === undefined);
});

test('A9: отмена с signal.reason -> reject именно reason', async () => {
  const ac = new AbortController();
  const customReason = new Error('my custom reason');
  ac.abort(customReason);
  let caught;
  try {
    await retry(() => 1, { signal: ac.signal });
  } catch (e) {
    caught = e;
  }
  assert.strictEqual(caught, customReason);
});

test('A10: поздний reject осиротевшей fn не становится unhandled', async () => {
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled += 1;
  };
  process.on('unhandledRejection', onUnhandled);

  const d = deferred();
  const ac = new AbortController();
  const p = retry(() => d.promise, { signal: ac.signal });
  await delay(20);
  ac.abort();
  try {
    await p;
  } catch {
    /* ожидаемо */
  }
  d.reject(new Error('late reject'));
  await drainLoop();

  process.off('unhandledRejection', onUnhandled);
  assert.strictEqual(unhandled, 0);
});

test('A11: поздний resolve осиротевшей fn отброшен, исход — reject отмены', async () => {
  const d = deferred();
  const ac = new AbortController();
  const p = retry(() => d.promise, { signal: ac.signal });
  await delay(20);
  ac.abort();
  await assert.rejects(() => p, (err) => err.name === 'AbortError');
  d.resolve('ignored late value');
  await delay(20);
});
