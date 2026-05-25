// Источник времени. Вынесен отдельно, чтобы в тестах можно было
// подставить поддельные часы и таймеры — иначе проверка задержек
// зависела бы от реального ожидания и была бы медленной и нестабильной.

'use strict';

/**
 * @typedef {object} TimeSource
 * @property {() => number} now - текущее время в мс.
 * @property {(cb: () => void, delayMs: number) => unknown} setTimer
 *   - запланировать колбэк; возвращает дескриптор для отмены.
 * @property {(handle: unknown) => void} clearTimer
 *   - отменить запланированный колбэк.
 */

// Настоящий источник времени поверх платформенных примитивов.
// performance.now() — монотонные часы: их значение не скачет при
// переводе системного времени или синхронизации по NTP, поэтому
// расчёт интервалов остаётся корректным.
// Таймер намеренно НЕ unref-ится: пока retry() ждёт паузу между
// попытками, процесс должен оставаться живым.
/** @type {TimeSource} */
const realTimeSource = {
  now() {
    return performance.now();
  },
  setTimer(cb, delayMs) {
    return setTimeout(cb, delayMs);
  },
  clearTimer(handle) {
    clearTimeout(handle);
  },
};

module.exports = { realTimeSource };
