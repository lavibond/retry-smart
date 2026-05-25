// retry-smart — тестовый helper: управляемый промис.
// Спецификация тестов §3.3.

'use strict';

/**
 * Создать промис, разрешаемый/реджектимый извне.
 * @template T
 * @returns {{promise: Promise<T>, resolve: (v:T)=>void, reject: (e:unknown)=>void}}
 */
function deferred() {
  /** @type {(v:any)=>void} */
  let resolve;
  /** @type {(e:unknown)=>void} */
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // @ts-ignore — resolve/reject гарантированно присвоены синхронно.
  return { promise, resolve, reject };
}

module.exports = { deferred };
