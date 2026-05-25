// Расчёт паузы между попытками.
//
// Шаги одинаковы для всех стратегий: посчитать «сырую» задержку,
// прижать её к потолку, добавить jitter. Пользовательская функция —
// особый случай: к ней ни потолок, ни jitter не применяются, её
// результат считается окончательным.

'use strict';

const DEFAULT_BASE = 1000;
const DEFAULT_MAX = 30000;

// Последняя страховка: что бы ни насчиталось, в таймер должно уйти
// конечное неотрицательное число. Отрицательное, NaN и Infinity
// схлопываем в 0 — это защищает от мусора и переполнения.
/**
 * @param {number} d
 * @returns {number}
 */
function clampFinal(d) {
  if (!Number.isFinite(d)) return 0; // NaN, Infinity, -Infinity
  if (d < 0) return 0;
  return d;
}

// Equal jitter: итог = d/2 + случайное в [0, d/2). Получается значение
// в диапазоне [d/2, d] — задержка размывается, но не схлопывается
// ниже половины, так что нарастающий backoff сохраняет смысл.
/**
 * @param {number} d - задержка после прижатия к потолку.
 * @param {() => number} random - источник случайности [0, 1).
 * @returns {number}
 */
function applyEqualJitter(d, random) {
  if (d === 0) return 0;
  const half = d / 2;
  return half + random() * half;
}

// «Сырая» задержка для встроенной стратегии перед попыткой n (n >= 2).
// Показатели подобраны так, что перед попыткой 2 задержка равна base,
// перед попыткой 3 — следующему шагу, и т.д.
/**
 * @param {'fixed'|'linear'|'exponential'} type
 * @param {number} base
 * @param {number} n - номер предстоящей попытки (>= 2).
 * @returns {number}
 */
function rawStrategyDelay(type, base, n) {
  switch (type) {
    case 'fixed':
      return base;
    case 'linear':
      return base * (n - 1);
    case 'exponential':
      return base * Math.pow(2, n - 2);
    default:
      // Сюда не попасть: тип уже проверен валидацией.
      return base;
  }
}

// Посчитать итоговую паузу перед попыткой n.
/**
 * @param {unknown} backoffSpec - стратегия-объект или функция (уже проверена).
 * @param {number} n - номер предстоящей попытки (>= 2).
 * @param {boolean} jitterEnabled - включён ли jitter.
 * @param {() => number} random - источник случайности.
 * @returns {number} пауза в мс: конечное число >= 0.
 */
function computeDelay(backoffSpec, n, jitterEnabled, random) {
  // Пользовательская функция расчёта задержки.
  if (typeof backoffSpec === 'function') {
    let raw;
    try {
      raw = backoffSpec(n);
    } catch {
      // Функция пользователя упала — не считаем это провалом всей
      // операции: просто берём паузу 0 и идём к следующей попытке.
      return 0;
    }
    // Результат приводим к числу: вернули строку или undefined —
    // получится NaN, и страховка ниже превратит его в 0.
    // Ни jitter, ни потолок к пользовательской функции не применяем:
    // она сама выразила, какой должна быть пауза.
    return clampFinal(Number(raw));
  }

  // Встроенная стратегия-объект.
  const spec = /** @type {{type:'fixed'|'linear'|'exponential',
    base?:number, max?:number}} */ (backoffSpec);
  const base = spec.base !== undefined ? spec.base : DEFAULT_BASE;
  const max = spec.max !== undefined ? spec.max : DEFAULT_MAX;

  let raw = rawStrategyDelay(spec.type, base, n);

  // Прижимаем к потолку. У fixed задержка постоянна — потолок ей не
  // нужен. У linear/exponential потолок обязателен: на больших n
  // экспонента иначе уходит в Infinity, поэтому такой случай тоже
  // сводим к max.
  let capped;
  if (spec.type === 'fixed') {
    capped = raw;
  } else if (!Number.isFinite(raw) || raw > Number.MAX_SAFE_INTEGER) {
    capped = max;
  } else {
    capped = Math.min(raw, max);
  }

  // jitter — поверх уже прижатого значения.
  const result = jitterEnabled ? applyEqualJitter(capped, random) : capped;

  return clampFinal(result);
}

module.exports = {
  computeDelay,
  clampFinal,
  applyEqualJitter,
  rawStrategyDelay,
  DEFAULT_BASE,
  DEFAULT_MAX,
};
