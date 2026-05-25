// Превращение пойманной ошибки в лёгкий снимок для истории.

'use strict';

// Приведение к строке, которое само не упадёт. У «экзотических»
// объектов toString может выбросить исключение — на этот случай
// возвращаем заглушку, чтобы ошибка не порождала новую ошибку.
/**
 * @param {unknown} v
 * @returns {string}
 */
function safeString(v) {
  try {
    return String(v);
  } catch {
    return '<unrepresentable error>';
  }
}

// Превратить любое пойманное значение в ErrorSnapshot.
// fn может бросить что угодно — не только Error, но и строку, число,
// null. Поэтому различаем два случая: объект и не-объект.
// Снимок намеренно не тащит ссылку на исходный объект, его cause,
// Response и т.п. — только примитивные поля.
/**
 * @param {unknown} error - пойманное/зареджекченное значение.
 * @param {number} attempt - номер попытки (с 1).
 * @param {number} appliedDelay - пауза перед этой попыткой, мс.
 * @returns {import('./errors.js').ErrorSnapshot}
 */
function toSnapshot(error, attempt, appliedDelay) {
  const isObject =
    (typeof error === 'object' && error !== null) ||
    typeof error === 'function';

  // Не-объект: брошены строка, число, boolean, bigint, symbol,
  // null или undefined. Имя унифицируем, сообщение — строковая форма.
  if (!isObject) {
    return {
      name: 'Error',
      message: safeString(error),
      attempt,
      appliedDelay,
    };
  }

  // Объект: вытягиваем стандартные поля ошибки, если они есть и
  // нужного типа. Чего нет — то в снимок не попадает.
  const obj = /** @type {Record<string, unknown>} */ (error);

  // Имя берём, только если это непустая строка; иначе — 'Error'.
  const rawName = obj.name;
  const name =
    typeof rawName === 'string' && rawName.length > 0 ? rawName : 'Error';

  // Сообщение: предпочитаем .message, иначе — строковую форму объекта.
  let message;
  if ('message' in obj && obj.message !== undefined) {
    message = safeString(obj.message);
  } else {
    message = safeString(error);
  }

  /** @type {import('./errors.js').ErrorSnapshot} */
  const snapshot = { name, message, attempt, appliedDelay };

  // code — частое поле сетевых ошибок Node (ECONNRESET и т.п.).
  if (typeof obj.code === 'string') {
    snapshot.code = obj.code;
  }
  // status — частое поле HTTP-ошибок.
  if (typeof obj.status === 'number') {
    snapshot.status = obj.status;
  }

  return snapshot;
}

module.exports = { toSnapshot, safeString };
