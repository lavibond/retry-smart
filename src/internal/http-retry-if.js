// Готовый предикат для типичной HTTP-логики: какие ошибки повторять,
// какие нет. Подходит и как retryIf для retry(), и как isFailure для
// CircuitBreaker — тип предиката у них общий.

'use strict';

// Коды, которые по умолчанию считаем временными и повторяем:
//   408 Request Timeout, 425 Too Early, 429 Too Many Requests,
//   500/502/503/504 — серверные и шлюзовые сбои.
// Прочие 4xx (400, 401, 403, 404 ...) — это «постоянные» ответы,
// повтор их не исправит.
const DEFAULT_RETRY_STATUSES = [408, 425, 429, 500, 502, 503, 504];

// Достать HTTP-код из ошибки. Разные клиенты кладут его по-разному,
// поэтому проверяем несколько привычных мест по очереди.
/**
 * @param {unknown} error
 * @returns {number | undefined}
 */
function extractStatus(error) {
  if (typeof error !== 'object' || error === null) {
    return undefined;
  }
  const e = /** @type {Record<string, unknown>} */ (error);
  // error.status — например, у ошибок с собственным полем статуса.
  if (typeof e.status === 'number') {
    return e.status;
  }
  // error.statusCode — встречается как альтернативное имя.
  if (typeof e.statusCode === 'number') {
    return e.statusCode;
  }
  // error.response.status — так кладёт статус axios и похожие клиенты.
  if (typeof e.response === 'object' && e.response !== null) {
    const resp = /** @type {Record<string, unknown>} */ (e.response);
    if (typeof resp.status === 'number') {
      return resp.status;
    }
  }
  // Кода нет — скорее всего это сетевой сбой (см. ниже).
  return undefined;
}

/**
 * Создать предикат для HTTP-логики.
 * @param {object} [config]
 * @param {number[]} [config.retryStatuses] - какие коды считать временными.
 * @param {boolean} [config.retryNetworkErrors] - повторять ли сетевые ошибки.
 * @returns {(error: unknown, context: object) => boolean}
 */
function httpRetryIf(config) {
  const cfg = config || {};
  const retryStatuses = Array.isArray(cfg.retryStatuses)
    ? cfg.retryStatuses
    : DEFAULT_RETRY_STATUSES;
  const retryNetworkErrors = cfg.retryNetworkErrors !== false;

  // Для быстрой проверки «код в списке?».
  const statusSet = new Set(retryStatuses);

  /**
   * @param {unknown} error
   * @param {object} _context - контекст попытки, здесь не нужен.
   * @returns {boolean}
   */
  return function httpRetryPredicate(error, _context) {
    const status = extractStatus(error);

    // Код есть — решаем по списку временных кодов.
    if (status !== undefined) {
      return statusSet.has(status);
    }

    // Кода нет — считаем ошибку сетевой (обрыв соединения, таймаут,
    // сбой DNS). Намеренно не пытаемся отличить «настоящую» сетевую
    // ошибку от любой другой ошибки без кода: лишний повтор безопаснее,
    // чем пропущенный сетевой сбой.
    return retryNetworkErrors;
  };
}

module.exports = { httpRetryIf, extractStatus, DEFAULT_RETRY_STATUSES };
