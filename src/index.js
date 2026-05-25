'use strict';

const { createRetry } = require('./internal/retry-core.js');
const { createCircuitBreaker } = require('./internal/circuit-core.js');
const { httpRetryIf } = require('./internal/http-retry-if.js');
const {
  RetryError,
  RetryConfigError,
  CircuitOpenError,
} = require('./internal/errors.js');

// Создаём публичные функцию/класс с реальным окружением (по умолчанию).
const retry = createRetry();
const CircuitBreaker = createCircuitBreaker();

module.exports = {
  retry,
  CircuitBreaker,
  httpRetryIf,
  RetryError,
  RetryConfigError,
  CircuitOpenError,
};
