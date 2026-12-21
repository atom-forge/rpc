---
title: Upgrading
type: chapter
---
# Upgrading

This chapter lists the changes that need action when you upgrade, version by version, newest first. Each change says what is different and what you have to do. Changes that need no action are only in the changelog.

## From 0.3.19 to 0.4.0

0.4.0 hardens the handler (CSRF protection, cache headers, body size limits), fixes the response handling, and tightens the client types. Most applications that use the Rpc client on both sides only need to review caching, body limits, and endpoints that throw `ZodError`. Custom (non-Rpc) clients and infrastructure in front of the handler need more attention: see the request and error format changes below.

> [!warning] Upgrade checklist
> Review every endpoint that calls `ctx.cache.set()`, every command that receives large bodies or files, every non-Rpc client of the API, and every place that checks `NETWORK_ERROR` or reads `$get` arrays.

### Caching is private by default

`ctx.cache.set(seconds)` sent `Cache-Control: public, max-age=…`, so shared caches (CDNs, proxies) could store personalized responses. It now sends `private`, which only lets the caller's browser store the response. Shared caching is opt-in.

| | 0.3.19 | 0.4.0 |
|---|---|---|
| `ctx.cache.set(60)` | `public, max-age=60` | `private, max-age=60` |
| `ctx.cache.set(60, {public: true})` | — | `public, max-age=60` |

Every response also carries `Vary: Accept` now, because the same URL returns MessagePack or JSON depending on the `Accept` header.

**What to do:** for responses that are identical for every caller and should be cached by a CDN, call `ctx.cache.set(seconds, {public: true})`. Leave the others as they are.

### Commands need an exact Content-Type

The handler matched the `Content-Type` header by substring and treated a missing header as MessagePack. Both allowed cross-site requests without a CORS preflight. The media type must now be exactly `application/json`, `application/msgpack`, or `multipart/form-data` (parameters such as `charset` are allowed).

| Request `Content-Type` | 0.3.19 | 0.4.0 |
|---|---|---|
| (missing) | decoded as MessagePack | `415` |
| `text/plain; x=application/json` | decoded as JSON | `415` |
| `application/json; charset=utf-8` | decoded as JSON | decoded as JSON |

**What to do:** nothing if you only use the Rpc client. Custom clients must send the exact `Content-Type` for command and long-query bodies.

### Multipart commands need the `x-atom-forge-rpc` header

Multipart bodies can be sent cross-site without a preflight, so multipart commands must now carry the `x-atom-forge-rpc` header; otherwise the handler responds with `403 Missing x-atom-forge-rpc header`. The Rpc client adds the header to uploads automatically.

**What to do:** nothing if you upload through the Rpc client. Custom clients must add `x-atom-forge-rpc: 1` to multipart requests. If plain HTML forms or other clients that cannot set headers must post multipart data, disable the check with `createHandler(api, '/rpc', {csrfProtection: false})` and protect against CSRF another way.

### Request bodies are limited

Request bodies had no size limit. The handler now rejects larger bodies with `413` before the endpoint runs, also when `Content-Length` is missing.

| Body | Default limit | Option |
|---|---|---|
| JSON / MessagePack command, long `$query` | 1 MiB | `maxBodySize` |
| Multipart upload | 100 MiB | `maxUploadSize` |

On the client, the call returns the status `HTTP:413`.

**What to do:** if endpoints accept larger bodies or files, raise the limits:

```typescript
const rpcHandler = createHandler(api, '/rpc', {
	maxBodySize: 10 * 1024 * 1024,
	maxUploadSize: 1024 * 1024 * 1024,
});
```

Also check the body size limit of any proxy in front of the handler.

### A `ZodError` thrown by an endpoint is an internal error

Any `ZodError` thrown while handling a call became `INVALID_ARGUMENT` with its `issues`, including errors from your own `.parse()` calls inside the endpoint, which leaked internal data shapes to the client. Now only the validation of the endpoint's `rpc.zod()` schema produces `INVALID_ARGUMENT`; a `ZodError` from your own code is an unhandled error (`INTERNAL_ERROR`, HTTP `500`, reported to `onError`).

**What to do:** if an endpoint validates input itself and relies on the thrown `ZodError` to answer `INVALID_ARGUMENT`, move that validation into the `rpc.zod()` schema, or catch the error and return an application error:

```typescript
const parsed = schema.safeParse(input);
if (!parsed.success) return rpc.error.invalidArgument({issues: parsed.error.issues});
```

### Unhandled errors use the negotiated format

An unhandled error was always answered with a JSON body. It is now encoded like every other response: MessagePack unless the request sends `Accept: application/json`. The status (`500`), the error code (`INTERNAL_ERROR`), and the `correlationId` are unchanged, and headers and cookies set before the error are kept. The server log line now contains the `correlationId`: `[rpc] Unhandled error in RPC handler (correlationId: …):`.

**What to do:** nothing if you use the Rpc client. Custom clients that parse error bodies as JSON must send `Accept: application/json`. Update log filters or alerts that match the old log message.

### `$get` arrays and objects

`$get` turned every value into text with `String(value)`: an array became `"a,b"` and an object `"[object Object]"`. On the server, a repeated query key kept only one value.

| `$get` argument | 0.3.19 (server receives) | 0.4.0 (server receives) |
|---|---|---|
| `{tags: ['a', 'b']}` | `{tags: 'a,b'}` | `{tags: ['a', 'b']}` |
| `{tags: ['a']}` | `{tags: 'a'}` | `{tags: ['a']}` |
| `{when: new Date(…)}` | `{when: 'Mon Jan 05 2026 …'}` | `{when: '2026-01-05T…Z'}` |
| `{filter: {a: 1}}` | `{filter: '[object Object]'}` | client throws `TypeError` |
| `?tag=a&tag=b` (raw URL) | one value | `{tag: ['a', 'b']}` |

Arrays are sent as repeated `key[]` parameters.

**What to do:** update `get` endpoints and their schemas that split comma-joined strings: they now receive string arrays (use for example `z.array(z.coerce.number())`). Send structured arguments with `$query` instead of `$get`. Update custom clients that build `$get` URLs by hand if they send arrays.

### Aborted calls report `ABORTED`

A call cancelled through `abortSignal` returned `NETWORK_ERROR`. It now returns `ABORTED`, also when the abort happens while the response body is read. The new `timeout` call option reports `TIMEOUT`.

**What to do:** if your code checks `res.isError('NETWORK_ERROR')` to detect cancellation, check `res.isError('ABORTED')` instead. Keep `NETWORK_ERROR` handling for real connection failures.

### Long `$query` calls are sent as POST

`$query` arguments always travelled in the URL, which failed with `414` or a proxy error for large arguments. When the URL would exceed `maxUrlLength` (a new `createClient` option, default 4096 characters), the client now sends the arguments as a MessagePack `POST` body, and the handler accepts `POST` for query endpoints. Such responses are not HTTP-cached.

**What to do:** if a proxy, firewall, or server middleware only allows `GET` for query endpoints, allow `POST` for them too, or raise `maxUrlLength` if your infrastructure accepts longer URLs. Do not rely on HTTP caching for queries with large arguments.

### The handler prefix matches whole path segments

`match()` checked `pathname.startsWith(prefix)`, so a handler mounted at `/rpc` also claimed `/rpcx/…` and `/rpc-admin/…`. It now matches only `/rpc` and `/rpc/…`, and `handle()` answers `404` for paths outside the prefix.

**What to do:** nothing in a typical setup. If you relied on the loose matching, mount separate handlers or change the prefix.

### Duplicate endpoint paths throw at startup

Endpoint names are converted to kebab-case paths. When two names produced the same path (for example `getUserID` and `getUserId` both become `get-user-id`), one endpoint silently replaced the other. `createHandler` now throws: `[rpc] Duplicate RPC path "get-user-id": …`.

**What to do:** if your application fails to start with this error, rename one of the endpoints.

### Status codes are validated

The `ctx.status.continue()`, `switchingProtocols()`, and `processing()` shortcuts are removed: a `1xx` status cannot be returned as an RPC response. `ctx.status.set()` now throws a `RangeError` for codes outside 200–599 instead of failing later in the `Response` constructor; the call ends with `INTERNAL_ERROR`.

**What to do:** remove calls to the removed shortcuts and any `ctx.status.set()` call with a code outside 200–599.

### Responses with 204, 205, and 304 have no body

With `ctx.status.noContent()` (or `205` / `304`), the endpoint's return value was still sent as the body: Node.js rejected the response (`INTERNAL_ERROR`), while Bun delivered the body. The response is now sent without a body, and the client receives `null` as the result.

**What to do:** do not return data from endpoints that set `204`, `205`, or `304`. Use `200` when the caller needs the result.

### Client argument and error types changed

The client types follow the runtime more closely, which can surface new type errors or make old casts unnecessary:

- Argument types come from the Zod schema's **input** type instead of its output type. Fields with `.default()` are optional on the client, and `z.coerce.number()` fields accept numbers.
- `args` can be omitted when the endpoint has no required arguments: `client.posts.list.$query()`.
- `res.isError(code)` narrows built-in codes even when the endpoint does not declare them: `INVALID_ARGUMENT` exposes `issues`, `INTERNAL_ERROR` exposes `correlationId`, and `NETWORK_ERROR`, `ABORTED`, and `TIMEOUT` expose `message`.

**What to do:** run the type checker after upgrading. Remove casts that worked around the old types, and adjust code that passed the schema's output type (for example a transformed value) as the call argument.
