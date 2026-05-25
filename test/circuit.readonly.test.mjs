// В sloppy-режиме (обычный node -e) присваивание молча игнорируется,
// поэтому проверка обязана идти в strict/модульном контексте.

import test from 'node:test';
import assert from 'node:assert';
import { CircuitBreaker } from '../src/index.mjs';

test('breaker.state только для чтения (strict -> TypeError)', () => {
  const b = new CircuitBreaker();
  assert.throws(
    () => {
      // @ts-expect-error — намеренное присваивание readonly-свойству.
      b.state = 'open';
    },
    TypeError,
  );
  assert.strictEqual(b.state, 'closed');
});
