import pkg from './index.js';

export const retry = pkg.retry;
export const CircuitBreaker = pkg.CircuitBreaker;
export const httpRetryIf = pkg.httpRetryIf;
export const RetryError = pkg.RetryError;
export const RetryConfigError = pkg.RetryConfigError;
export const CircuitOpenError = pkg.CircuitOpenError;

export default pkg;
