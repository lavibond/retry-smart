'use strict';

const test = require('node:test');
const assert = require('node:assert');
const {
  CircuitBreaker,
  CircuitOpenError,
  RetryConfigError,
  httpRetryIf,
} = require('../src/index.js');
const { deferred } = require('./helpers/deferred.js');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const drainLoop = async () => {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r));
};
const failFn = () => {
  throw new Error('fail');
};

test('CB1: failureThreshold провалов -> OPEN', async () => {
  const b = new CircuitBreaker({ failureThreshold: 3 });
  for (let i = 0; i < 3; i += 1) {
    try {
      await b.run(failFn);
    } catch {
      /* ожидаемо */
    }
  }
  assert.strictEqual(b.state, 'open');
});

test('CB2: в OPEN run() reject CircuitOpenError, fn не вызвана', async () => {
  const b = new CircuitBreaker({ failureThreshold: 1 });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  let calls = 0;
  await assert.rejects(
    () =>
      b.run(() => {
        calls += 1;
        return 1;
      }),
    (err) => err instanceof CircuitOpenError,
  );
  assert.strictEqual(calls, 0);
});

test('CB3/CB4: после resetTimeout -> HALF-OPEN; успешный пробный -> CLOSED', async () => {
  const b = new CircuitBreaker({ failureThreshold: 2, resetTimeout: 50 });
  for (let i = 0; i < 2; i += 1) {
    try {
      await b.run(failFn);
    } catch {
      /* открыли */
    }
  }
  assert.strictEqual(b.state, 'open');
  await delay(70);
  let calls = 0;
  await b.run(() => {
    calls += 1;
    return 'probe';
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(b.state, 'closed');
});

test('CB5: провальный пробный -> OPEN', async () => {
  const b = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 50 });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  await delay(70);
  try {
    await b.run(failFn);
  } catch {
    /* пробный провалился */
  }
  assert.strictEqual(b.state, 'open');
});

test('CB6: HALF-OPEN — ровно один пробный, остальные reject', async () => {
  const b = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 50 });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  await delay(70);
  let probeCalls = 0;
  const d = deferred();
  const probe = b.run(() => {
    probeCalls += 1;
    return d.promise;
  });
  let openRejects = 0;
  const others = [];
  for (let i = 0; i < 9; i += 1) {
    others.push(
      b
        .run(() => {
          probeCalls += 1;
          return 1;
        })
        .catch((err) => {
          if (err instanceof CircuitOpenError) openRejects += 1;
        }),
    );
  }
  await Promise.all(others);
  assert.strictEqual(openRejects, 9);
  d.resolve('done');
  await probe.catch(() => {});
  assert.strictEqual(probeCalls, 1);
});

test('CB7: успех в CLOSED сбрасывает счётчик провалов', async () => {
  const b = new CircuitBreaker({ failureThreshold: 5 });
  for (let i = 0; i < 4; i += 1) {
    try {
      await b.run(failFn);
    } catch {
      /* ничего */
    }
  }
  await b.run(() => 'ok');
  for (let i = 0; i < 4; i += 1) {
    try {
      await b.run(failFn);
    } catch {
      /* ничего */
    }
  }
  assert.strictEqual(b.state, 'closed');
});

test('CB8: isFailure возвращает false -> счётчик не растёт', async () => {
  const b = new CircuitBreaker({ failureThreshold: 2, isFailure: () => false });
  for (let i = 0; i < 10; i += 1) {
    try {
      await b.run(failFn);
    } catch {
      /* ничего */
    }
  }
  assert.strictEqual(b.state, 'closed');
});

test('CB9: синхронный throw в CLOSED трактуется как провал', async () => {
  const b = new CircuitBreaker({ failureThreshold: 1 });
  try {
    await b.run(() => {
      throw new Error('sync');
    });
  } catch {
    /* ничего */
  }
  assert.strictEqual(b.state, 'open');
});

test('CB10: отмена пробного — state остаётся half-open', async () => {
  const b = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 40 });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  await delay(55);
  const d = deferred();
  const ac = new AbortController();
  const probe = b.run(() => d.promise, { signal: ac.signal });
  await delay(15);
  ac.abort();
  await assert.rejects(() => probe, (err) => err.name === 'AbortError');
  d.resolve('late');
  await delay(15);
  assert.strictEqual(b.state, 'half-open');
  let calls = 0;
  try {
    await b.run(() => {
      calls += 1;
      return 'ok';
    });
  } catch {
    /* ничего */
  }
  assert.strictEqual(calls, 1);
});

test('CB11: уже отменённый signal на входе run()', async () => {
  const b = new CircuitBreaker({ failureThreshold: 3 });
  const ac = new AbortController();
  ac.abort();
  let calls = 0;
  await assert.rejects(
    () =>
      b.run(
        () => {
          calls += 1;
          return 1;
        },
        { signal: ac.signal },
      ),
    (err) => err.name === 'AbortError',
  );
  assert.strictEqual(calls, 0);
  assert.strictEqual(b.state, 'closed');
});

test('CB12: failureThreshold:0 -> синхронный RetryConfigError', () => {
  assert.throws(
    () => new CircuitBreaker({ failureThreshold: 0 }),
    (err) => err instanceof RetryConfigError,
  );
});

test('CB13: внутри onStateChange state уже == to', async () => {
  let inside = null;
  const b = new CircuitBreaker({
    failureThreshold: 1,
    onStateChange: () => {
      inside = b.state;
    },
  });
  try {
    await b.run(failFn);
  } catch {
    /* ничего */
  }
  assert.strictEqual(inside, 'open');
});

test('CB14: successThreshold:2 — провал между пробными сбрасывает счётчик', async () => {
  const b = new CircuitBreaker({
    failureThreshold: 1,
    resetTimeout: 30,
    successThreshold: 2,
  });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  await delay(45);
  await b.run(() => 'ok1');
  assert.strictEqual(b.state, 'half-open');
  try {
    await b.run(failFn);
  } catch {
    /* провал пробного */
  }
  assert.strictEqual(b.state, 'open');
  await delay(45);
  await b.run(() => 'a');
  await b.run(() => 'b');
  assert.strictEqual(b.state, 'closed');
});

test('CB15: resetTimeout истёк, run() не вызывали -> state всё ещё open', async () => {
  const b = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 30 });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  await delay(55);
  assert.strictEqual(b.state, 'open');
});

test('CB16: первый run после resetTimeout — переход reset-timeout', async () => {
  const transitions = [];
  const b = new CircuitBreaker({
    failureThreshold: 1,
    resetTimeout: 30,
    onStateChange: (f, t, info) => {
      transitions.push(`${f}->${t}:${info.reason}`);
    },
  });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  await delay(45);
  transitions.length = 0;
  await b.run(() => 'probe-ok');
  assert.ok(transitions.includes('open->half-open:reset-timeout'));
  assert.ok(transitions.includes('half-open->closed:probe-success'));
});

test('CB17: fn внутри run получает signal в ctx', async () => {
  const b = new CircuitBreaker();
  const ac = new AbortController();
  let seen = null;
  await b.run(
    (ctx) => {
      seen = ctx.signal;
      return 1;
    },
    { signal: ac.signal },
  );
  assert.strictEqual(seen, ac.signal);
});

test('CB18: отмена пробного — поздний reject не unhandled', async () => {
  let unhandled = 0;
  const onUnhandled = () => {
    unhandled += 1;
  };
  process.on('unhandledRejection', onUnhandled);

  const b = new CircuitBreaker({ failureThreshold: 1, resetTimeout: 30 });
  try {
    await b.run(failFn);
  } catch {
    /* открыли */
  }
  await delay(45);
  const d = deferred();
  const ac = new AbortController();
  const probe = b.run(() => d.promise, { signal: ac.signal });
  await delay(15);
  ac.abort();
  try {
    await probe;
  } catch {
    /* ожидаемо */
  }
  d.reject(new Error('late probe reject'));
  await drainLoop();

  process.off('unhandledRejection', onUnhandled);
  assert.strictEqual(unhandled, 0);
});

test('CB20: конкурентные провалы в CLOSED — счётчик корректен', async () => {
  const b = new CircuitBreaker({ failureThreshold: 10 });
  const conc = [];
  for (let i = 0; i < 5; i += 1) {
    conc.push(b.run(failFn).catch(() => {}));
  }
  await Promise.all(conc);
  assert.strictEqual(b.state, 'closed');
});

test('CB-integration: httpRetryIf как isFailure', async () => {
  // 404 не копит брейкер.
  let b = new CircuitBreaker({ failureThreshold: 3, isFailure: httpRetryIf() });
  for (let i = 0; i < 5; i += 1) {
    try {
      await b.run(() => {
        const e = new Error('nf');
        e.status = 404;
        throw e;
      });
    } catch {
      /* ничего */
    }
  }
  assert.strictEqual(b.state, 'closed');
  // 503 копит.
  b = new CircuitBreaker({ failureThreshold: 3, isFailure: httpRetryIf() });
  for (let i = 0; i < 3; i += 1) {
    try {
      await b.run(() => {
        const e = new Error('srv');
        e.status = 503;
        throw e;
      });
    } catch {
      /* ничего */
    }
  }
  assert.strictEqual(b.state, 'open');
});

test('CB-config: невалидные опции конструктора -> RetryConfigError', () => {
  assert.throws(
    () => new CircuitBreaker({ resetTimeout: -1 }),
    (err) => err instanceof RetryConfigError,
  );
  assert.throws(
    () => new CircuitBreaker({ successThreshold: 0 }),
    (err) => err instanceof RetryConfigError,
  );
  assert.throws(
    () => new CircuitBreaker({ successThreshold: 2.5 }),
    (err) => err instanceof RetryConfigError,
  );
  assert.throws(
    () => new CircuitBreaker({ isFailure: /** @type {any} */ ('no') }),
    (err) => err instanceof RetryConfigError,
  );
  assert.throws(
    () => new CircuitBreaker({ onStateChange: /** @type {any} */ (42) }),
    (err) => err instanceof RetryConfigError,
  );
  assert.throws(
    () => new CircuitBreaker(/** @type {any} */ ('not an object')),
    (err) => err instanceof RetryConfigError,
  );
});

test('CB-config: run() с невалидными аргументами -> RetryConfigError', () => {
  const b = new CircuitBreaker();
  assert.throws(
    () => b.run(/** @type {any} */ (123)),
    (err) => err instanceof RetryConfigError,
  );
  assert.throws(
    () => b.run(() => 1, /** @type {any} */ ({ signal: {} })),
    (err) => err instanceof RetryConfigError,
  );
});

test('CB-config: валидные опции — не бросает', () => {
  assert.doesNotThrow(
    () =>
      new CircuitBreaker({
        failureThreshold: 3,
        resetTimeout: 5000,
        successThreshold: 2,
        isFailure: () => true,
        onStateChange: () => {},
      }),
  );
});
