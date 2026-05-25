'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { computeDelay } = require('../src/internal/backoff.js');
const { ErrorHistory } = require('../src/internal/history.js');

const r0 = () => 0; // random -> нижняя граница jitter
const r1 = () => 0.999999; // random -> верхняя граница

test('B1: exponential base=1000 -> 1000,2000,4000 (jitter off)', () => {
  const exp = { type: 'exponential', base: 1000, max: 30000 };
  assert.strictEqual(computeDelay(exp, 2, false, r0), 1000);
  assert.strictEqual(computeDelay(exp, 3, false, r0), 2000);
  assert.strictEqual(computeDelay(exp, 4, false, r0), 4000);
});

test('B2: linear base=500 -> 500,1000,1500', () => {
  const lin = { type: 'linear', base: 500, max: 30000 };
  assert.strictEqual(computeDelay(lin, 2, false, r0), 500);
  assert.strictEqual(computeDelay(lin, 3, false, r0), 1000);
  assert.strictEqual(computeDelay(lin, 4, false, r0), 1500);
});

test('B3: fixed base=300 -> всегда 300', () => {
  const fix = { type: 'fixed', base: 300 };
  assert.strictEqual(computeDelay(fix, 2, false, r0), 300);
  assert.strictEqual(computeDelay(fix, 5, false, r0), 300);
});

test('B4: exponential при большом n -> max, не Infinity', () => {
  const exp = { type: 'exponential', base: 1000, max: 30000 };
  const d40 = computeDelay(exp, 40, false, r0);
  assert.strictEqual(d40, 30000);
  assert.ok(Number.isFinite(d40));
  assert.strictEqual(computeDelay(exp, 100, false, r0), 30000);
});

test('B5: equal jitter d=1000 -> диапазон [500,1000]', () => {
  const fix = { type: 'fixed', base: 1000 };
  assert.strictEqual(computeDelay(fix, 2, true, r0), 500);
  const high = computeDelay(fix, 2, true, r1);
  assert.ok(high > 999 && high <= 1000);
  for (let i = 0; i < 1000; i += 1) {
    const d = computeDelay(fix, 2, true, Math.random);
    assert.ok(d >= 500 && d <= 1000);
  }
});

test('B6: jitter off -> точно d', () => {
  assert.strictEqual(
    computeDelay({ type: 'fixed', base: 1000 }, 2, false, r0),
    1000,
  );
});

test('B7: BackoffFn -> jitter не применяется', () => {
  assert.strictEqual(computeDelay(() => 250, 2, true, r0), 250);
});

test('B8/B9/B13/B14: BackoffFn некорректный возврат -> 0', () => {
  assert.strictEqual(computeDelay(() => -50, 2, false, r0), 0);
  assert.strictEqual(computeDelay(() => Infinity, 2, false, r0), 0);
  assert.strictEqual(computeDelay(() => /** @type {any} */ ('abc'), 2, false, r0), 0);
  assert.strictEqual(computeDelay(() => /** @type {any} */ (undefined), 2, false, r0), 0);
});

test('B10: BackoffFn бросает -> задержка 0', () => {
  assert.strictEqual(
    computeDelay(
      () => {
        throw new Error('x');
      },
      2,
      false,
      r0,
    ),
    0,
  );
});


function snap(n) {
  return { name: 'E', message: 'm' + n, attempt: n, appliedDelay: 0 };
}

test('E1/E3: усечение — длина ровно maxErrorHistory, маркер вторым', () => {
  const h = new ErrorHistory(100);
  for (let i = 1; i <= 200; i += 1) h.push(snap(i));
  const b = h.build();
  assert.strictEqual(b.length, 100);
  assert.strictEqual(b[0].attempt, 1);
  assert.strictEqual(b[1].name, 'RetrySmartTruncationMarker');
  assert.strictEqual(b[b.length - 1].attempt, 200);
  assert.strictEqual(h.count, 200);
});

test('noTrunc: attempts <= max -> без маркера', () => {
  const h = new ErrorHistory(100);
  for (let i = 1; i <= 3; i += 1) h.push(snap(i));
  const b = h.build();
  assert.strictEqual(b.length, 3);
  assert.ok(b.every((s) => s.name !== 'RetrySmartTruncationMarker'));
});

test('exact: attempts == max -> длина max, без маркера', () => {
  const h = new ErrorHistory(5);
  for (let i = 1; i <= 5; i += 1) h.push(snap(i));
  const b = h.build();
  assert.strictEqual(b.length, 5);
  assert.deepStrictEqual(
    b.map((s) => s.attempt),
    [1, 2, 3, 4, 5],
  );
});

test('E7: maxErrorHistory=1 -> только последний снимок', () => {
  const h = new ErrorHistory(1);
  for (let i = 1; i <= 5; i += 1) h.push(snap(i));
  const b = h.build();
  assert.strictEqual(b.length, 1);
  assert.strictEqual(b[0].attempt, 5);
});

test('E8: maxErrorHistory=2 -> первый и последний', () => {
  const h = new ErrorHistory(2);
  for (let i = 1; i <= 5; i += 1) h.push(snap(i));
  const b = h.build();
  assert.strictEqual(b.length, 2);
  assert.strictEqual(b[0].attempt, 1);
  assert.strictEqual(b[1].attempt, 5);
});

test('E9: пик памяти истории O(maxErrorHistory)', () => {
  const h = new ErrorHistory(100);
  for (let i = 1; i <= 5000; i += 1) {
    h.push(snap(i));
    assert.ok(h.inMemorySize <= 100, 'пик памяти не превышает maxErrorHistory');
  }
});
