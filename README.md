# retry-smart

Small, zero-dependency **retry** and **circuit breaker** for Node.js and the
browser — with defaults that are actually safe: exponential backoff with a
**mandatory cap**, **jitter on by default**, and a predictable error type.

- Zero runtime dependencies.
- Dual ESM + CommonJS, ships TypeScript types.
- `retry()` — retry a flaky async operation.
- `CircuitBreaker` — stop hammering a service that is already down.
- `httpRetryIf()` — ready-made predicate for typical HTTP logic.

```bash
npm install retry-smart
```

Requires Node.js 20+ (or any modern browser).

---

## ⚠️ Read this first: when retrying is dangerous

Retrying is **not always safe**. Before you wrap a call in `retry()`, ask one
question: **is this operation safe to run more than once?**

- **Safe to retry** — reading data (`GET`), idempotent writes (`PUT` with a
  fixed id, `DELETE`), anything that produces the same result whether it runs
  once or five times.
- **Dangerous to retry** — non-idempotent writes: "charge the card", "send the
  email", "create a new order", most `POST` requests. If the first attempt
  actually succeeded on the server but the *response* got lost, a retry runs
  it **again** — a double charge, a duplicate order.

`retry-smart` will retry **whatever you give it** — it cannot know whether your
operation is idempotent. That is your responsibility.

If an operation is not naturally idempotent, make it so before retrying:
attach an **idempotency key** that the server recognizes, so a repeated request
is detected and not executed twice. Only then wrap it in `retry()`.

When in doubt, do not retry writes.

---

## Quick start

```js
// CommonJS
const { retry, CircuitBreaker, httpRetryIf } = require('retry-smart');

// ESM
import { retry, CircuitBreaker, httpRetryIf } from 'retry-smart';
```

Retry a flaky read:

```js
const data = await retry(() => fetch('/api/data').then((r) => r.json()));
```

Retry only on sensible HTTP errors:

```js
const res = await retry(() => fetch('/api/data'), {
  retryIf: httpRetryIf(),
});
```

Protect a struggling service with a circuit breaker:

```js
const breaker = new CircuitBreaker({ failureThreshold: 5 });

const res = await breaker.run(() => fetch('/api/data'));
```

---

## `retry(fn, options?)`

Runs `fn`. If it fails, waits, then runs it again — up to `attempts` times.
On success, resolves with the value. If every attempt fails, rejects with a
`RetryError`.

`fn` receives an `AttemptContext` (`{ attempt, signal }`) and may return a
value or a promise.

### Options

| Option | Type | Default | Meaning |
|---|---|---|---|
| `attempts` | `number` | `3` | Max attempts, including the first. Integer ≥ 1. |
| `backoff` | object \| function | `exponential` | Delay strategy between attempts (see below). |
| `jitter` | `boolean` | `true` | Randomize the delay to avoid synchronized retries. |
| `retryIf` | `(error, ctx) => boolean` | retry all | Decide whether to retry after a given failure. |
| `signal` | `AbortSignal` | — | Cancel pending retries. |
| `onRetry` | `(info) => void` | — | Called after each failed attempt. |
| `maxErrorHistory` | `number` | `100` | Cap on the stored error history. Integer ≥ 1. |

### Backoff

`backoff` is either a strategy object or a function.

```js
// Strategy object: 'fixed' | 'linear' | 'exponential'
{ type: 'exponential', base: 1000, max: 30000 }
```

- `base` — base delay in ms (default `1000`).
- `max` — **mandatory upper bound** in ms (default `30000`). Exponential growth
  is always capped, so a delay can never blow up to hours.

Delay before attempt `n` (before jitter):

- `fixed` — always `base`.
- `linear` — `base * (n - 1)`.
- `exponential` — `base * 2^(n - 2)`, capped at `max`.

Or pass your own function — it receives the upcoming attempt number and
returns the delay in ms. With a custom function, jitter is **not** applied:
the value you return is used as-is.

```js
await retry(fn, { backoff: (attempt) => attempt * 500 });
```

### Jitter

On by default. `retry-smart` uses **equal jitter**: the final delay lands
between `delay / 2` and `delay`. This spreads out clients that failed at the
same moment, so they do not all retry in lockstep and overwhelm a recovering
service. Set `jitter: false` for an exact, predictable delay.

### Cancellation

Pass an `AbortSignal` to stop retrying:

```js
const controller = new AbortController();
const promise = retry(() => fetch('/api/data'), { signal: controller.signal });

controller.abort(); // stops scheduling further attempts
```

Cancellation stops *scheduling new attempts*. It does **not** abort an
operation that is already in flight — to make your operation itself
interruptible, observe the same signal inside `fn` via `ctx.signal`:

```js
await retry((ctx) => fetch('/api/data', { signal: ctx.signal }), {
  signal: controller.signal,
});
```

On cancellation, `retry()` rejects with an abort error (not a `RetryError`).

### Errors

When every attempt fails, `retry()` rejects with a **`RetryError`** — always,
even if there was only one attempt.

```js
try {
  await retry(() => fetch('/api/data'), { attempts: 4 });
} catch (err) {
  // err.name      -> 'RetryError'
  // err.attempts  -> how many attempts were actually made
  // err.errors    -> array of lightweight error snapshots, oldest first
  // err.lastError -> snapshot of the most recent error
}
```

`RetryError` extends `AggregateError`. Each entry in `err.errors` is a
lightweight **snapshot** (`name`, `message`, `code?`, `status?`, `attempt`,
`appliedDelay`) — it does not hold references to the live error objects, so it
will not keep heavy objects (responses, sockets) alive.

A misconfiguration — bad options, or `fn` that is not a function — throws a
**`RetryConfigError`** **synchronously**, before any attempt runs. This is a
separate channel from operation failures: fix the calling code, do not catch
and retry it.

### Observability

`onRetry` is called after every failed attempt, including the last one:

```js
await retry(fn, {
  onRetry: (info) => {
    // info.attempt      -> which attempt failed (from 1)
    // info.error        -> error snapshot
    // info.nextDelay    -> planned delay before the next attempt, ms
    // info.elapsed      -> time since retry() started, ms
    // info.willRetry    -> whether another attempt is planned
  },
});
```

`willRetry` reflects *intent*: it is `true` if another attempt is planned. A
cancellation arriving during the delay can still prevent that attempt — so for
exact metrics, count actual retries, not `onRetry` calls.

---

## `CircuitBreaker`

A retry handles a **brief** hiccup. A circuit breaker handles a **prolonged**
outage: once a service has failed enough times, the breaker stops calling it
entirely for a while, giving it room to recover instead of piling on load.

A breaker has three states:

- **closed** — normal. Calls go through; consecutive failures are counted.
- **open** — after `failureThreshold` failures in a row, calls are rejected
  immediately with `CircuitOpenError` — `fn` is not run at all.
- **half-open** — after `resetTimeout`, the next call is allowed through as a
  single trial request. If it succeeds, the breaker closes; if it fails, it
  opens again.

```js
const breaker = new CircuitBreaker({
  failureThreshold: 5,    // failures in a row before opening
  resetTimeout: 60000,    // ms to stay open before a trial request
  successThreshold: 1,    // successful trials needed to close again
});

try {
  const res = await breaker.run(() => fetch('/api/data'));
} catch (err) {
  if (err.name === 'CircuitOpenError') {
    // breaker is open — the service is being given a break
  }
}
```

A `CircuitBreaker` is **long-lived**: create one instance per protected
resource and reuse it. A breaker created fresh for every call never
accumulates state and is pointless.

`breaker.state` is a read-only getter returning `'closed'`, `'open'` or
`'half-open'`.

### Breaker options

| Option | Type | Default | Meaning |
|---|---|---|---|
| `failureThreshold` | `number` | `5` | Consecutive failures before opening. |
| `resetTimeout` | `number` | `60000` | Ms to stay open before a trial request. |
| `successThreshold` | `number` | `1` | Successful trials needed to close. |
| `isFailure` | `(error, ctx) => boolean` | all errors | Whether an error counts as a service failure. |
| `onStateChange` | `(from, to, info) => void` | — | Called on every state transition. |

`run(fn, { signal })` accepts an `AbortSignal` for that single call,
independent of any signal used with `retry()`.

---

## `httpRetryIf(config?)`

A ready-made predicate for typical HTTP logic. Works both as `retryIf` for
`retry()` and as `isFailure` for `CircuitBreaker`.

```js
await retry(() => fetch('/api/data'), { retryIf: httpRetryIf() });
```

It retries on **transient** status codes — `408, 425, 429, 500, 502, 503,
504` by default — and on **network errors** (no status code: connection
reset, timeout, DNS failure). It does not retry other `4xx` codes such as
`400`, `401`, `403`, `404`, which a retry would not fix.

```js
httpRetryIf({
  retryStatuses: [429, 503],   // override the transient set
  retryNetworkErrors: false,   // do not retry network errors
});
```

The status code is read from `error.status`, `error.statusCode`, or
`error.response.status` (the shape `axios` and similar clients use).

---

## TypeScript

Types ship with the package — no `@types/...` needed.

```ts
import { retry, RetryError, type RetryOptions } from 'retry-smart';

const data = await retry<MyData>(() => fetchMyData());
```

---

## Migrating from `p-retry`

The ideas are similar; a few differences worth knowing:

- **Failure type.** `retry-smart` always rejects with a `RetryError` carrying
  the full attempt history. There is no separate "abort" helper — to stop
  retrying from a predicate, return `false` from `retryIf`.
- **Jitter is on by default.** With `p-retry` you typically get bare
  exponential backoff; here the delay is jittered unless you set
  `jitter: false`.
- **The cap is mandatory.** `exponential`/`linear` always have a `max`
  (default `30000` ms) — the delay cannot grow without bound.
- **Circuit breaker included.** No separate package needed for outage
  protection.

---

## License

MIT © lavibond

---
---

# retry-smart (по-русски)

Маленький **retry** и **circuit breaker** без зависимостей — для Node.js и
браузера. С настройками по умолчанию, которые действительно безопасны:
экспоненциальная задержка с **обязательным потолком**, **jitter включён по
умолчанию** и предсказуемый тип ошибки.

- Ноль runtime-зависимостей.
- Двойная сборка ESM + CommonJS, в комплекте типы TypeScript.
- `retry()` — повтор нестабильной асинхронной операции.
- `CircuitBreaker` — перестать долбить сервис, который уже лежит.
- `httpRetryIf()` — готовый предикат для типичной HTTP-логики.

```bash
npm install retry-smart
```

Нужен Node.js 20+ (или любой современный браузер).

---

## ⚠️ Сначала прочитайте: когда повтор опасен

Повторять запрос **не всегда безопасно**. Прежде чем обернуть вызов в
`retry()`, ответьте на один вопрос: **безопасно ли выполнять эту операцию
больше одного раза?**

- **Повторять можно** — чтение данных (`GET`), идемпотентные записи (`PUT` с
  фиксированным id, `DELETE`) — всё, что даёт один и тот же результат, сколько
  бы раз ни выполнялось: один раз или пять.
- **Повторять опасно** — неидемпотентные записи: «списать деньги», «отправить
  письмо», «создать новый заказ», большинство `POST`-запросов. Если первая
  попытка на самом деле **удалась** на сервере, но *ответ* потерялся по
  дороге, повтор выполнит её **ещё раз** — двойное списание, дубль заказа.

`retry-smart` повторит **всё, что вы ему передадите** — он не может знать,
идемпотентна ли ваша операция. Это ваша ответственность.

Если операция не идемпотентна по своей природе — сделайте её таковой до
повтора: добавьте **ключ идемпотентности**, который сервер распознаёт, чтобы
повторный запрос был замечен и не выполнен дважды. И только потом оборачивайте
её в `retry()`.

Сомневаетесь — не повторяйте записи.

---

## Быстрый старт

```js
// CommonJS
const { retry, CircuitBreaker, httpRetryIf } = require('retry-smart');

// ESM
import { retry, CircuitBreaker, httpRetryIf } from 'retry-smart';
```

Повтор нестабильного чтения:

```js
const data = await retry(() => fetch('/api/data').then((r) => r.json()));
```

Повтор только на разумных HTTP-ошибках:

```js
const res = await retry(() => fetch('/api/data'), {
  retryIf: httpRetryIf(),
});
```

Защита перегруженного сервиса circuit breaker'ом:

```js
const breaker = new CircuitBreaker({ failureThreshold: 5 });

const res = await breaker.run(() => fetch('/api/data'));
```

---

## `retry(fn, options?)`

Выполняет `fn`. При сбое ждёт и выполняет снова — до `attempts` раз. При
успехе возвращает значение. Если все попытки провалились — реджектится
`RetryError`.

`fn` получает `AttemptContext` (`{ attempt, signal }`) и может вернуть
значение или промис.

### Опции

| Опция | Тип | По умолчанию | Назначение |
|---|---|---|---|
| `attempts` | `number` | `3` | Максимум попыток, включая первую. Целое ≥ 1. |
| `backoff` | объект \| функция | `exponential` | Стратегия задержки между попытками (см. ниже). |
| `jitter` | `boolean` | `true` | Размывать задержку, чтобы повторы не шли синхронно. |
| `retryIf` | `(error, ctx) => boolean` | повторять все | Решает, повторять ли после конкретного провала. |
| `signal` | `AbortSignal` | — | Отмена запланированных повторов. |
| `onRetry` | `(info) => void` | — | Вызывается после каждой провалившейся попытки. |
| `maxErrorHistory` | `number` | `100` | Предел хранимой истории ошибок. Целое ≥ 1. |

### Backoff

`backoff` — это либо объект-стратегия, либо функция.

```js
// Объект-стратегия: 'fixed' | 'linear' | 'exponential'
{ type: 'exponential', base: 1000, max: 30000 }
```

- `base` — базовая задержка в мс (по умолчанию `1000`).
- `max` — **обязательный верхний предел** в мс (по умолчанию `30000`).
  Экспоненциальный рост всегда ограничен, поэтому задержка не может разрастись
  до часов.

Задержка перед попыткой `n` (до jitter):

- `fixed` — всегда `base`.
- `linear` — `base * (n - 1)`.
- `exponential` — `base * 2^(n - 2)`, ограничено `max`.

Либо передайте свою функцию — она получает номер предстоящей попытки и
возвращает задержку в мс. К своей функции jitter **не** применяется:
возвращённое значение используется как есть.

```js
await retry(fn, { backoff: (attempt) => attempt * 500 });
```

### Jitter

Включён по умолчанию. `retry-smart` использует **equal jitter**: итоговая
задержка попадает в диапазон между `задержка / 2` и `задержка`. Это разводит
во времени клиентов, упавших в один и тот же момент, чтобы они не повторяли
запрос синхронно и не добивали восстанавливающийся сервис. Поставьте
`jitter: false` для точной, предсказуемой задержки.

### Отмена

Передайте `AbortSignal`, чтобы прекратить повторы:

```js
const controller = new AbortController();
const promise = retry(() => fetch('/api/data'), { signal: controller.signal });

controller.abort(); // прекращает планирование дальнейших попыток
```

Отмена прекращает *планирование новых попыток*. Она **не** прерывает операцию,
которая уже выполняется — чтобы операция сама была прерываемой, наблюдайте тот
же сигнал внутри `fn` через `ctx.signal`:

```js
await retry((ctx) => fetch('/api/data', { signal: ctx.signal }), {
  signal: controller.signal,
});
```

При отмене `retry()` реджектится ошибкой отмены (не `RetryError`).

### Ошибки

Когда все попытки провалились, `retry()` реджектится **`RetryError`** —
всегда, даже если попытка была всего одна.

```js
try {
  await retry(() => fetch('/api/data'), { attempts: 4 });
} catch (err) {
  // err.name      -> 'RetryError'
  // err.attempts  -> сколько попыток было реально сделано
  // err.errors    -> массив лёгких снимков ошибок, от старых к новым
  // err.lastError -> снимок самой свежей ошибки
}
```

`RetryError` наследует `AggregateError`. Каждый элемент `err.errors` — это
лёгкий **снимок** (`name`, `message`, `code?`, `status?`, `attempt`,
`appliedDelay`) — он не держит ссылок на живые объекты ошибок, поэтому не
удерживает в памяти тяжёлые объекты (ответы, сокеты).

Неправильная конфигурация — плохие опции или `fn`, который не функция, —
бросает **`RetryConfigError`** **синхронно**, до того как выполнится хоть одна
попытка. Это отдельный канал от сбоев операции: чините код вызова, а не
ловите и повторяйте.

### Наблюдаемость

`onRetry` вызывается после каждой провалившейся попытки, включая последнюю:

```js
await retry(fn, {
  onRetry: (info) => {
    // info.attempt      -> какая попытка провалилась (с 1)
    // info.error        -> снимок ошибки
    // info.nextDelay    -> запланированная задержка перед следующей попыткой, мс
    // info.elapsed      -> время с момента старта retry(), мс
    // info.willRetry    -> запланирована ли ещё попытка
  },
});
```

`willRetry` отражает *намерение*: оно `true`, если следующая попытка
запланирована. Отмена, пришедшая во время задержки, всё ещё может эту попытку
предотвратить — поэтому для точных метрик считайте фактические повторы, а не
вызовы `onRetry`.

---

## `CircuitBreaker`

Повтор справляется с **кратким** сбоем. Circuit breaker справляется с
**долгим** отказом: после того как сервис провалился достаточное число раз,
брейкер перестаёт его вызывать вообще на какое-то время — даёт ему
восстановиться, вместо того чтобы наваливать нагрузку.

У брейкера три состояния:

- **closed** — норма. Вызовы проходят; считаются провалы подряд.
- **open** — после `failureThreshold` провалов подряд вызовы немедленно
  отклоняются `CircuitOpenError` — `fn` не выполняется вовсе.
- **half-open** — после `resetTimeout` следующий вызов пропускается как один
  пробный запрос. Если он успешен — брейкер закрывается; если провалился —
  снова размыкается.

```js
const breaker = new CircuitBreaker({
  failureThreshold: 5,    // провалов подряд до размыкания
  resetTimeout: 60000,    // мс в open до пробного запроса
  successThreshold: 1,    // успешных пробных для возврата в closed
});

try {
  const res = await breaker.run(() => fetch('/api/data'));
} catch (err) {
  if (err.name === 'CircuitOpenError') {
    // брейкер разомкнут — сервису дают передышку
  }
}
```

`CircuitBreaker` — **долгоживущий**: создавайте один экземпляр на защищаемый
ресурс и переиспользуйте его. Брейкер, создаваемый заново на каждый вызов,
никогда не накапливает состояние и бесполезен.

`breaker.state` — геттер только для чтения, возвращает `'closed'`, `'open'`
или `'half-open'`.

### Опции брейкера

| Опция | Тип | По умолчанию | Назначение |
|---|---|---|---|
| `failureThreshold` | `number` | `5` | Провалов подряд до размыкания. |
| `resetTimeout` | `number` | `60000` | Мс в open до пробного запроса. |
| `successThreshold` | `number` | `1` | Успешных пробных для закрытия. |
| `isFailure` | `(error, ctx) => boolean` | все ошибки | Считать ли ошибку сбоем сервиса. |
| `onStateChange` | `(from, to, info) => void` | — | Вызывается при каждой смене состояния. |

`run(fn, { signal })` принимает `AbortSignal` для этого одного вызова,
независимо от любого сигнала, использованного с `retry()`.

---

## `httpRetryIf(config?)`

Готовый предикат для типичной HTTP-логики. Работает и как `retryIf` для
`retry()`, и как `isFailure` для `CircuitBreaker`.

```js
await retry(() => fetch('/api/data'), { retryIf: httpRetryIf() });
```

Он повторяет на **временных** статус-кодах — `408, 425, 429, 500, 502, 503,
504` по умолчанию — и на **сетевых ошибках** (без статус-кода: обрыв
соединения, таймаут, сбой DNS). Он не повторяет прочие `4xx`-коды вроде
`400`, `401`, `403`, `404`, которые повтор не исправит.

```js
httpRetryIf({
  retryStatuses: [429, 503],   // переопределить набор временных кодов
  retryNetworkErrors: false,   // не повторять сетевые ошибки
});
```

Статус-код читается из `error.status`, `error.statusCode` или
`error.response.status` (форма, которую используют `axios` и похожие клиенты).

---

## TypeScript

Типы поставляются с пакетом — `@types/...` не нужен.

```ts
import { retry, RetryError, type RetryOptions } from 'retry-smart';

const data = await retry<MyData>(() => fetchMyData());
```

---

## Миграция с `p-retry`

Идеи похожи; несколько отличий, которые стоит знать:

- **Тип ошибки.** `retry-smart` всегда реджектится `RetryError`, несущим
  полную историю попыток. Отдельного хелпера «abort» нет — чтобы прекратить
  повторы из предиката, верните `false` из `retryIf`.
- **Jitter включён по умолчанию.** С `p-retry` вы обычно получаете чистый
  экспоненциальный backoff; здесь задержка размывается jitter'ом, если только
  не поставить `jitter: false`.
- **Потолок обязателен.** У `exponential`/`linear` всегда есть `max` (по
  умолчанию `30000` мс) — задержка не может расти бесконечно.
- **Circuit breaker в комплекте.** Для защиты от долгого отказа отдельный
  пакет не нужен.

---

## Лицензия

MIT © lavibond
