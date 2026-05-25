// retry-smart — публичные TypeScript-декларации.
// Соответствуют Дизайну API (ревизия 3) и Контракту (ревизия 5).

/**
 * Контекст попытки, передаётся в операцию и в предикат.
 * Дизайн API §2.2.
 */
export interface AttemptContext {
  /** Номер текущей попытки, начиная с 1. Для CircuitBreaker всегда 1. */
  readonly attempt: number;
  /** Сигнал отмены, переданный в retry()/run(), либо undefined. */
  readonly signal: AbortSignal | undefined;
}

/**
 * Операция, которую выполняет retry()/CircuitBreaker.run().
 * Может вернуть значение напрямую или промис. Дизайн API §2.1.
 */
export type RetryFn<T> = (context: AttemptContext) => T | Promise<T>;

/**
 * Нормализованный лёгкий снимок ошибки. Не содержит ссылок на живые
 * объекты. Контракт §2.1, Дизайн API §3.1.
 */
export interface ErrorSnapshot {
  /** error.name исходной ошибки, либо 'Error'. */
  readonly name: string;
  /** error.message исходной ошибки, приведённый к строке. */
  readonly message: string;
  /** error.code, если присутствовал. */
  readonly code?: string;
  /** error.status, если присутствовал. */
  readonly status?: number;
  /** Номер попытки (с 1); 0 для внутреннего маркера усечения. */
  readonly attempt: number;
  /** Задержка, применённая перед этой попыткой, мс (0 для попытки 1). */
  readonly appliedDelay: number;
}

/**
 * Предикат: единый тип для retryIf и isFailure. Получает ЖИВУЮ ошибку
 * (не снимок). Дизайн API §2.5, §0.2.
 */
export type RetryPredicate = (
  error: unknown,
  context: AttemptContext,
) => boolean;

/** Объект, передаваемый в onRetry. Дизайн API §2.6. */
export interface RetryInfo {
  /** Номер провалившейся попытки (с 1). */
  readonly attempt: number;
  /** Задержка, применённая перед этой провалившейся попыткой, мс. */
  readonly appliedDelay: number;
  /** Запланированная задержка перед следующей попыткой, мс (0 если её нет). */
  readonly nextDelay: number;
  /** Снимок ошибки этой попытки. */
  readonly error: ErrorSnapshot;
  /** Время от старта retry() до этого момента, мс. */
  readonly elapsed: number;
  /** Намерение выполнить следующую попытку (намерение, не гарантия). */
  readonly willRetry: boolean;
}

/** Уведомительный колбэк о провале попытки. Дизайн API §2.6. */
export type RetryNotification = (info: RetryInfo) => void;

/** Встроенная стратегия backoff. Дизайн API §2.4. */
export interface BackoffStrategy {
  /** Тип стратегии. */
  type: 'fixed' | 'linear' | 'exponential';
  /** Базовая задержка, мс. Целое >= 0. По умолчанию 1000. */
  base?: number;
  /** Потолок задержки, мс. Целое >= 0. По умолчанию 30000. */
  max?: number;
}

/**
 * Пользовательская функция расчёта задержки. Получает номер предстоящей
 * попытки (с 2), возвращает задержку в мс. Дизайн API §2.4.
 */
export type BackoffFn = (attempt: number) => number;

/** Описание backoff: стратегия либо функция. Дизайн API §2.4. */
export type BackoffSpec = BackoffStrategy | BackoffFn;

/** Опции retry(). Дизайн API §2.3. */
export interface RetryOptions {
  /** Максимум попыток (включая первую). Целое >= 1. По умолчанию 3. */
  attempts?: number;
  /** Стратегия задержки. По умолчанию exponential base 1000 max 30000. */
  backoff?: BackoffSpec;
  /** Включён ли jitter. По умолчанию true. */
  jitter?: boolean;
  /** Предикат: повторять ли после конкретного провала. */
  retryIf?: RetryPredicate;
  /** Сигнал отмены. */
  signal?: AbortSignal;
  /** Уведомление после каждого провала попытки. */
  onRetry?: RetryNotification;
  /** Верхняя граница длины истории ошибок. Целое >= 1. По умолчанию 100. */
  maxErrorHistory?: number;
}

/**
 * Повторять асинхронную операцию при временном сбое.
 * При полном провале реджектится RetryError. Контракт §1.
 *
 * @example
 * const data = await retry(() => fetch('/api/data'));
 */
export function retry<T>(
  fn: RetryFn<T>,
  options?: RetryOptions,
): Promise<T>;

/** Состояние circuit breaker. Дизайн API §4.3. */
export type CircuitState = 'closed' | 'open' | 'half-open';

/** Информация о переходе состояния брейкера. Дизайн API §4.4. */
export interface StateChangeInfo {
  /** Счётчик последовательных провалов на момент перехода. */
  readonly failureCount: number;
  /** Что вызвало переход. */
  readonly reason:
    | 'threshold'
    | 'probe-success'
    | 'probe-failure'
    | 'reset-timeout';
  /** Время, проведённое в предыдущем состоянии, мс. */
  readonly elapsed: number;
}

/** Уведомительный колбэк о переходе состояния брейкера. Дизайн API §4.4. */
export type StateChangeNotification = (
  from: CircuitState,
  to: CircuitState,
  info: StateChangeInfo,
) => void;

/** Опции конструктора CircuitBreaker. Дизайн API §4.1. */
export interface CircuitBreakerOptions {
  /** Провалов подряд в CLOSED до перехода в OPEN. Целое >= 1. По умолч. 5. */
  failureThreshold?: number;
  /** Длительность OPEN до перехода в HALF-OPEN, мс. По умолчанию 60000. */
  resetTimeout?: number;
  /** Успешных пробных для HALF-OPEN -> CLOSED. Целое >= 1. По умолчанию 1. */
  successThreshold?: number;
  /** Предикат: считать ли ошибку провалом для счётчика брейкера. */
  isFailure?: RetryPredicate;
  /** Уведомление при переходе состояния. */
  onStateChange?: StateChangeNotification;
}

/** Опции вызова CircuitBreaker.run(). Дизайн API §4.2. */
export interface CircuitRunOptions {
  /** Сигнал отмены для этого вызова run(). Независим от signal в retry(). */
  signal?: AbortSignal;
}

/**
 * Circuit breaker: защита от долгого сбоя. Долгоживущий инстанс на
 * защищаемый ресурс. Контракт §6.
 *
 * @example
 * const breaker = new CircuitBreaker({ failureThreshold: 5 });
 * await breaker.run(() => fetch('/api'));
 */
export class CircuitBreaker {
  constructor(options?: CircuitBreakerOptions);
  /** Выполнить операцию под защитой брейкера. */
  run<T>(fn: RetryFn<T>, runOptions?: CircuitRunOptions): Promise<T>;
  /** Текущее состояние (только чтение). */
  readonly state: CircuitState;
}

// Конфигурация httpRetryIf.
export interface HttpRetryConfig {
  /**
   * Статус-коды, считающиеся временными (повторять).
   * По умолчанию [408, 425, 429, 500, 502, 503, 504].
   */
  retryStatuses?: number[];
  // Повторять ли сетевые ошибки. По умолчанию true.
  retryNetworkErrors?: boolean;
}

/**
 * Готовый предикат для типичной HTTP-логики. Применим как retryIf в
 * retry() и как isFailure в CircuitBreaker. Контракт §7.
 *
 * @example
 * await retry(() => fetch('/api'), { retryIf: httpRetryIf() });
 */
export function httpRetryIf(config?: HttpRetryConfig): RetryPredicate;

// Ошибка полного провала retry(). Наследует AggregateError.
export class RetryError extends AggregateError {
  readonly name: 'RetryError';
  // Полная история снимков, от старых к новым.
  readonly errors: ErrorSnapshot[];
  // Истинное число выполненных попыток.
  readonly attempts: number;
  // Снимок последней (самой свежей) ошибки.
  readonly lastError: ErrorSnapshot;
}


// Ошибка неправильного использования пакета (невалидные опции).
// Бросается синхронно. Контракт §3, ADR-006.
export class RetryConfigError extends Error {
  readonly name: 'RetryConfigError';
}

// Ошибка отклонения вызова брейкером в состоянии OPEN.
export class CircuitOpenError extends Error {
  readonly name: 'CircuitOpenError';
}
