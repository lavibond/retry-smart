// Накопитель истории ошибок с усечением.
//
// Если попыток очень много, держать в памяти снимок каждой — расточительно.
// Поэтому история усекается, но не «в лоб»: первый снимок ценен (в нём
// часто корневая причина), последние снимки ценны (они самые свежие),
// а вот середину можно отбросить. Усечение идёт на лету, по ходу
// добавления, так что в памяти никогда не лежит больше maxErrorHistory
// снимков — независимо от того, сколько было попыток.

'use strict';

// Имя-метка снимка-заглушки, который ставится на место отброшенной
// середины. Деталь реализации, наружу не выносится.
const TRUNCATION_MARKER_NAME = 'RetrySmartTruncationMarker';

class ErrorHistory {
  /** @param {number} maxErrorHistory - сколько снимков держать максимум (>= 1). */
  constructor(maxErrorHistory) {
    /** @type {number} */
    this.max = maxErrorHistory;
    // Самый первый снимок — он не вытесняется никогда.
    /** @type {import('./errors.js').ErrorSnapshot | undefined} */
    this._first = undefined;
    // Самый последний снимок — нужен отдельно для вырожденных max 1 и 2.
    /** @type {import('./errors.js').ErrorSnapshot | undefined} */
    this._last = undefined;
    // Скользящее окно снимков, начиная со второго.
    /** @type {import('./errors.js').ErrorSnapshot[]} */
    this._window = [];
    // Сколько снимков уже вытеснено из окна (для текста маркера).
    /** @type {number} */
    this._dropped = 0;
    // Сколько снимков добавлено всего — настоящее число, а не длина окна.
    /** @type {number} */
    this._count = 0;
  }

  /** @param {import('./errors.js').ErrorSnapshot} snapshot */
  push(snapshot) {
    this._count += 1;
    this._last = snapshot;

    if (this._first === undefined) {
      // Первый снимок уходит в _first и в окно не попадает.
      this._first = snapshot;
      return;
    }

    if (this.max >= 3) {
      // Окно держит снимки начиная со второго. Его ёмкость — (max - 1):
      // если усечения не будет, итог соберётся как [first, ...window] и
      // даст до max элементов. Лишний снимок с начала окна вытесняем —
      // это и есть «отброшенная середина».
      this._window.push(snapshot);
      if (this._window.length > this.max - 1) {
        this._window.shift();
        this._dropped += 1;
      }
    }
    // Для max 1 и 2 окно не нужно — хватает _first и _last.
  }

  /** @returns {number} настоящее число добавленных снимков. */
  get count() {
    return this._count;
  }

  // Сколько снимков реально удерживается в памяти прямо сейчас.
  // Используется тестом, проверяющим, что память не растёт с числом
  // попыток.
  /** @returns {number} */
  get inMemorySize() {
    if (this.max >= 3) {
      return (this._first !== undefined ? 1 : 0) + this._window.length;
    }
    // max 1 или 2: _first и _last могут быть одним и тем же объектом.
    if (this._first === this._last) {
      return this._first !== undefined ? 1 : 0;
    }
    return (
      (this._first !== undefined ? 1 : 0) + (this._last !== undefined ? 1 : 0)
    );
  }

  // Собрать итоговый массив для RetryError.errors.
  /** @returns {import('./errors.js').ErrorSnapshot[]} */
  build() {
    const H = this.max;
    const truncated = this._count > H;

    // max 1: оставляем только самый свежий снимок.
    if (H === 1) {
      return this._last !== undefined ? [this._last] : [];
    }

    // max 2: первый и последний, без маркера.
    if (H === 2) {
      const res = [];
      if (this._first !== undefined) res.push(this._first);
      // Если попытка была всего одна, _first и _last совпадают.
      if (this._last !== undefined && this._last !== this._first) {
        res.push(this._last);
      }
      return res;
    }

    // max >= 3, усечения не было: первый плюс всё окно.
    if (!truncated) {
      const all = [];
      if (this._first !== undefined) all.push(this._first);
      for (const s of this._window) all.push(s);
      return all;
    }

    // max >= 3, было усечение: [первый, маркер, ...последние (max-2)].
    // Маркер ставим вторым, а не последним, — чтобы последний элемент
    // массива по-прежнему был настоящей свежей ошибкой.
    /** @type {import('./errors.js').ErrorSnapshot} */
    const marker = {
      name: TRUNCATION_MARKER_NAME,
      message: `${this._dropped} intermediate error snapshot(s) omitted`,
      attempt: 0,
      appliedDelay: 0,
    };
    const tailCount = H - 2;
    const tail = this._window.slice(this._window.length - tailCount);
    /** @type {import('./errors.js').ErrorSnapshot[]} */
    const res = [];
    if (this._first !== undefined) res.push(this._first);
    res.push(marker);
    for (const s of tail) res.push(s);
    return res;
  }
}

module.exports = { ErrorHistory, TRUNCATION_MARKER_NAME };
