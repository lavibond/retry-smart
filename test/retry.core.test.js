// retry-smart — тесты: базовое поведение retry 

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { retry, RetryError } = require('../src/index.js');

// Быстрый backoff для тестов, где задержка не важна.
const fast = { type: 'fixed', base: 1 };

test('R1: успех с первой попытки', async () => {
  let calls = 0;
  const r = await retry(() => {
    calls += 1;
    return 'V';
  });
  assert.strictEqual(r, 'V');
  assert.strictEqual(calls, 1);
});

test('R2: успех со второй попытки', async () => {
  let calls = 0;
  const r = await retry(
    () => {
      calls += 1;
      if (calls < 2) throw new Error('retry me');
      return 'ok2';
    },
    { backoff: fast },
  );
  assert.strictEqual(r, 'ok2');
  assert.strictEqual(calls, 2);
});

test('R3: провал всех 3 попыток -> RetryError', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      retry(
        () => {
          calls += 1;
          throw new Error('boom');
        },
        { backoff: fast },
      ),
    (err) => {
      assert.ok(err instanceof RetryError);
      assert.strictEqual(err.errors.length, 3);
      assert.strictEqual(err.attempts, 3);
      return true;
    },
  );
  assert.strictEqual(calls, 3);
});

test('R4: attempts:1, провал -> RetryError, без задержек', async () => {
  await assert.rejects(
    () => retry(() => { throw new Error('once'); }, { attempts: 1 }),
    (err) => {
      assert.ok(err instanceof RetryError);
      assert.strictEqual(err.errors.length, 1);
      assert.strictEqual(err.attempts, 1);
      return true;
    },
  );
});

test('R5: attempts:1, успех', async () => {
  let calls = 0;
  const r = await retry(
    () => {
      calls += 1;
      return 'single';
    },
    { attempts: 1 },
  );
  assert.strictEqual(r, 'single');
  assert.strictEqual(calls, 1);
});

test('R6: fn возвращает не-промис', async () => {
  const r = await retry(() => 42);
  assert.strictEqual(r, 42);
});

test('R7: синхронный throw на попытке 1, успех на 2', async () => {
  let calls = 0;
  const r = await retry(
    () => {
      calls += 1;
      if (calls < 2) throw new Error('sync throw');
      return 'after-sync';
    },
    { backoff: fast },
  );
  assert.strictEqual(r, 'after-sync');
  assert.strictEqual(calls, 2);
});

test('R8: синхронный throw на последней попытке — retry() не бросает синхронно', async () => {
  let syncThrew = false;
  let p;
  try {
    p = retry(() => { throw new Error('always sync'); }, {
      attempts: 2,
      backoff: fast,
    });
  } catch {
    syncThrew = true;
  }
  assert.strictEqual(syncThrew, false, 'retry() не должен бросать синхронно');
  await assert.rejects(() => p, (err) => err instanceof RetryError);
});

test('R9: fn реджектится значением null', async () => {
  await assert.rejects(
    () => retry(() => Promise.reject(null), { attempts: 1 }),
    (err) => {
      assert.strictEqual(err.errors[0].name, 'Error');
      assert.strictEqual(err.errors[0].message, 'null');
      return true;
    },
  );
});

test('R10: fn реджектится строкой', async () => {
  await assert.rejects(
    () => retry(() => Promise.reject('oops'), { attempts: 1 }),
    (err) => {
      assert.strictEqual(err.errors[0].name, 'Error');
      assert.strictEqual(err.errors[0].message, 'oops');
      return true;
    },
  );
});
