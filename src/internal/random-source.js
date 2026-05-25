// Источник случайных чисел для jitter. Вынесен отдельно по той же
// причине, что и часы: в тестах нужен предсказуемый «random», чтобы
// проверять границы задержки точно, а не угадывать.

'use strict';

/**
 * @typedef {object} RandomSource
 * @property {() => number} random - число в диапазоне [0, 1).
 */

// Настоящий источник поверх Math.random(). Криптостойкость здесь не
// нужна: jitter лишь разводит во времени запросы клиентов, упавших
// одновременно, — это не про безопасность.
/** @type {RandomSource} */
const realRandomSource = {
  random() {
    return Math.random();
  },
};

module.exports = { realRandomSource };
