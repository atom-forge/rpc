# Changelog

## [Unreleased]

---

## [0.4.0] - 2026-12-21

### Added

- `TODO.md` for planned work and a `notes/` folder for ideas, plans, and specs, with rules in `AGENTS.md`: neither is an instruction, finished items leave `TODO.md`, and neither is shipped. The former `ideas/` folder moved to `notes/`; `TODO.md` lists the remaining framework tasks.
- Add a self-contained English BookMD book in `book/`, with a front page, ordered chapters adapted from the documentation, metadata for navigation and external inclusion, Mermaid diagrams for type sharing and the request/response lifecycle, callouts highlighting validation, error handling, middleware returns, and content negotiation, and practical explanations around examples and integration choices.
- Add `TODO.md` with a prioritized list of fixes from a project review, covering security (CSRF, cache headers), missing exports, response handling bugs, client typing issues, documentation errors, and missing tests/CI.
- Export `ServerContext`, `ClientContext`, and the public types `ServerMiddleware`, `ClientMiddleware`, `CallOptions`, `OnProgress`, `ApiDefinition`, `ApiClientDefinition`, `MiddlewareConfig`, `CookieManager`, and `CookieOptions` from the package entry point, so the documented custom server context pattern works.
- Add a `csrfProtection` option to `createHandler` (default `true`) and a `{public?: boolean}` option to `ctx.cache.set()`.
- **Breaking:** Add `maxBodySize` (default 1 MiB) and `maxUploadSize` (default 100 MiB) options to `createHandler`; larger request bodies are rejected with `413` before the endpoint runs, including streamed bodies without `Content-Length`.
- Add an `onError(error, ctx, correlationId)` option to `createHandler` for reporting unhandled endpoint errors.
- Client middleware can short-circuit by returning its own `RpcResponse` (e.g. `RpcResponse.ok(cached)`) without calling `next()`.
- `isError(code)` now narrows built-in codes to their shapes (`INVALID_ARGUMENT` → `issues`, `INTERNAL_ERROR` → `correlationId`, `NETWORK_ERROR` → `message`); export the `BuiltinRpcError` and `RpcValidationIssue` types.
- Add a `cors` option to `createHandler` (allowed origins, credentials, allowed/exposed headers, preflight max-age): it answers `OPTIONS` preflights and adds `Access-Control-*` and `Vary: Origin` headers to every response; without it, behavior is unchanged.
- **Breaking:** `$get` arguments now support arrays (sent as repeated `key[]` parameters and parsed back as string arrays, including single-element arrays) and `Date` values (ISO strings); repeated plain query keys become arrays on the server.
- **Breaking:** Report cancelled calls as `ABORTED` instead of `NETWORK_ERROR`, including aborts while the response body is read; `isError('ABORTED')` narrows to `{message}`.
- Zod argument schemas now support async refinements.
- Add a `transport` option to `createClient` (`createClient('/rpc', { transport: rpcHandler })` or any `(request) => Promise<Response>`), enabling in-process SSR calls and framework-provided fetch functions; client middleware still runs.
- Add a `timeout` call option; timed-out calls report `TIMEOUT` (`isError('TIMEOUT')` narrows to `{message}`) and the timer is cleared when the call finishes.
- **Breaking:** `$query` calls whose URL would exceed `maxUrlLength` (a new `createClient` option, default 4096) now send their arguments as a MessagePack `POST` body; the handler accepts `POST` queries with JSON or MessagePack bodies.
- Add an *Upgrading* chapter (`book/upgrading.md`, carried over to `docs/en` and `docs/hu`, linked from the book, the docs indexes, and `README-AI.md`) with the 0.3.19 → 0.4.0 migration notes: every change that needs action, with before/after behavior and what to do.
- Add a test suite (`bun run test`) that runs under both Node.js and Bun, compile-time type tests, a CI workflow for pushes and pull requests, and a test step before publishing.

### Changed

- **Breaking:** Only argument validation maps to `INVALID_ARGUMENT`; a `ZodError` thrown inside an endpoint implementation is now treated as an unhandled error (`INTERNAL_ERROR`) instead of leaking its issues to the client.
- **Breaking:** `$get` now throws a `TypeError` for object arguments instead of sending `"[object Object]"`.
- `rpc.error.*` helpers now always keep their own error code; `details` / `result` can no longer override the `atomforge.rpc.error` key.
- `package.json` `exports` lists the `types` condition first, as TypeScript recommends.
- Stop tracking the `.idea/` IDE folder and ignore it.
- Unify the repository name after the `tango` → `rpc` rename: `package.json` `repository` now uses `git+https://github.com/atom-forge/rpc.git` (the form npm provenance expects), the lockfile carries the `@atom-forge/rpc` package name, and the idea notes refer to Rpc instead of Tango.
- Replace Hungarian code comments in the client source with English ones and fix the `ClientContext` JSDoc for `abortSignal` and `onProgress`.
- Translate the 0.3.18 changelog entry to English.
- Add documentation rules in `AGENTS.md`: the `book/` BookMD book is the source of truth (intro, usage chapters, upgrading, AI Notes); changes flow one way to `docs/en/` (a single page or chapter files mirroring the book, depending on size; AI Notes stays book-only) and then to its Hungarian translation in `docs/hu/`; every change that may require user action is documented in `book/upgrading.md` (with `Unreleased` as the target version until it is decided) and marked **Breaking:** in the changelog; `README-AI.md` is kept in sync with the AI Notes chapter.
- Document that `rpc.error.internalError()` returns HTTP `200` while unhandled exceptions return `500` with the same code, and that middleware assignments on `cfg` append rather than replace.
- Fix documentation: the Next.js App Router adapter receives the `Request` directly, the Express adapter now streams the body correctly and keeps multiple `Set-Cookie` headers, and the `get` + Zod example uses `z.coerce.number()` because plain GET arguments are strings.
- Agent instructions follow the AtomForge structure: `AGENTS.md` holds a short project description, a pointer to `README-AI.md`, the documentation model, and when to read which rule file. `AGENTS/devrules.md` holds this package's own development rules, source layout, and commands; `AGENTS/changelog.md` and `AGENTS/documentation.md` are shared and identical in every AtomForge package (`documentation.md` covers the book-first and reference-first documentation models, BookMD authoring with a link to the canonical BookMD LLM reference, the upgrading chapter, and `README-AI.md` versus AI Notes).
- `README.md` has a uniform *Documentation* section linking to the published book, the English and Hungarian docs, and `README-AI.md`.

### Removed

- **Breaking:** Remove the `ctx.status.continue()`, `switchingProtocols()`, and `processing()` shortcuts; 1xx statuses cannot be returned as an RPC response.

### Fixed

- **Breaking:** Responses with status `204`, `205`, or `304` are now sent without a body; previously Node.js rejected them and the call failed with `INTERNAL_ERROR`.
- **Breaking:** `ctx.status.set()` now throws a clear `RangeError` for codes outside 200–599 instead of failing later in the `Response` constructor.
- **Breaking:** `createHandler`'s `match()` and `handle()` now match the prefix on a path segment boundary, so `/rpc` no longer captures `/rpcx` or `/rpc-admin`.
- **Breaking:** Unhandled endpoint errors are now returned in the negotiated format (MessagePack or JSON) with the headers and cookies set so far, and the `correlationId` sent to the client is now logged with the error.
- The client now uses the middleware chain's return value; previously a middleware returning without calling `next()` crashed the call, and `clientLogger` did not return the response it received.
- **Breaking:** Client argument types now use the Zod schema's input type, so fields with defaults are optional, and `args` can be omitted for endpoints without required arguments.
- A malformed multipart body now returns `400` instead of `500`.
- Building a request no longer removes file arguments from `ctx.args`, so a client middleware that retries `next()` resends the files and `ctx.getArgs()` still contains them.
- Progress-tracked calls (XHR) now send cookies cross-origin (`withCredentials`), matching the fetch path.
- **Breaking:** `createHandler` now throws at startup when two endpoint names map to the same kebab-case path (e.g. `getUserID` and `getUserId`) instead of silently overwriting one.

### Security

- **Breaking:** Block CSRF on commands: the handler now matches the exact request media type instead of a substring (so CORS-safelisted values such as `text/plain; x=application/json` are rejected), no longer treats a missing `Content-Type` as MessagePack (`415`), and requires the `x-atom-forge-rpc` header on multipart commands (`403`); the client sends this header automatically for uploads.
- **Breaking:** GET cache headers now default to `Cache-Control: private` instead of `public`, so personalized responses are not stored by shared caches; use `ctx.cache.set(seconds, {public: true})` to opt in.
- Every RPC response now includes `Vary: Accept`, preventing shared caches from serving a MessagePack response to a JSON client or vice versa.

---

## [0.3.19] - 2026-10-07

### Changed

- Replace `docs/llm/index.md` with a root-level `README-AI.md` covering essential usage rules, server/client examples, and links to detailed English documentation; update the README link and include the guide in the published npm package.

---

## [0.3.18] - 2026-07-30

### Changed

- **Client logger** — collects the browser console output of each RPC call and prints it as a single group; the group header shows the call type, the HTTP and RPC status, and the server and client timing.

---

## [0.3.16] - 2026-07-30

### Added

- Add `.request(args, options?)` to client RPC methods for in-process handler tests without an HTTP server.
- Add `.response(response)` and `.handle(handler, args, options?)` helpers for decoded in-process test responses.

---

## [0.3.15] - 2026-06-01

### Changed

- **npm publish workflow** — switched the GitHub Actions release job to the explicit Node 24 + Bun build + `npm publish --ignore-scripts` flow to better match npm trusted publishing recommendations and avoid implicit script behavior during CI release runs.

---

## [0.3.14] - 2026-06-01

### Changed

- **`prepublishOnly` release flow** — removed the legacy prepublish automation script and limited publish-time work to a plain build so GitHub Actions trusted publishing can run without npm login, version bumping, or git mutations.

---

## [0.3.13] - 2026-06-01

### Added

- **npm publish workflow** — added a GitHub Actions workflow that publishes the package to npm on `v*` tag pushes using trusted publishing.

---

## [0.3.11] - 2026-05-20

### Added

- **Hungarian documentation** — added a full translation of the documentation in the `docs/hu/` folder.

### Changed

- **Documentation restructuring** — split the monolithic `README.en.md` into multiple smaller markdown files under the `docs/en/` directory for better readability and navigation.
- **npm package contents** — updated `package.json` to explicitly include the `docs/` folder and root `README` files (`README.md`, `README.en.md`, `README.hu.md`) in the published package.

---

## [0.3.3] - 2026-03-28

### Fixed

- **Node.js / Bun compatibility for file uploads** — some runtimes (e.g. Node.js/undici) do not preserve the MIME type of a blob when using multipart form data. If `argsBlob.type` is empty, the server now falls back to `application/msgpack` instead of throwing a `ParseError`.

---

## [0.3.2] - 2026-03-23

### Added

- **Patron License** — added own license document (`LICENSE`).

### Changed

- **`package.json` metadata** — keywords, repository URL, author and license fields updated.
- **README** — license and contribution sections expanded.

---

## [0.3.0] - 2026-03-xx

### Added

- **Client logger** (`src/client/logger.ts`) — standalone module for client-side debug logging.
- **Cookie utility** (`src/util/cookies.ts`) — cookie handler utility for server context.
- **`ServerContext` cookie API** — `ctx.cookies` is now available in handlers.

### Changed

- **Documentation restructuring** — `README.md` split into `README.en.md`, `README.hu.md`, `README.llm.md` files.
- **`createClient` logger integration** — debug logging is now handled via the dedicated logger module.

---

## [0.2.0] - 2026-02-27

### Breaking Changes

- **URL format changed.** Client-side calls now generate dot-separated, fully `kebab-case` URLs.
  - Old: `/api/users/getProfile`
  - New: `/api/users.get-profile`
- **SvelteKit routing:** it is recommended to change `src/routes/api/[...path]/+server.ts` to `[path]` to prevent partial processing of old format requests.

### Added

- **`flattenApiDefinition`** — at server startup, a flat `Map<string, { rpcType, handler }>` is built from the API definition. Each `handler` is a pre-assembled pipeline closure (middlewares + Zod validation + implementation), so only a `Map.get()` and a function call are needed per request.
- **`camelToKebabCase`** utility (`src/util/string.ts`) — shared helper function between client and server, with a regex that correctly handles acronyms (`getUserID` → `get-user-id`).
- **415 Unsupported Media Type** response for unknown `Content-Type` in `command` requests (previously it silently tried with msgpackr).

### Changed

- **`tango.ts` refactor** — duplication of `query`/`command`/`get` triad and Zod handling removed. Two internal helpers (`makeDescriptor`, `makeZodMethodSet`) replace the previous ~195 line triplicated logic (reduced to ~76 lines).
- **`endpointMap`** — renamed from the misleading `flatMap` name.
- **Client debug logging** — `isDebug` constant (previously a twice-evaluated condition); in case of error, the error appears inside the console group, and the group always closes (previously it remained open in case of pipeline error).
- **Client `middlewareMap` keys** — updated to a format consistent with the new URL convention (dot separator, kebab-case).

### Fixed

- **Heterogeneous File array upload** — the upload logic now checks if all array elements are `File` (`every()`), not just the first one.
- **`abortSignal` / `onProgress`** — unnecessary ternary operator removed in `ClientContext` constructor.

---

## [0.1.7] - 2026-xx-xx

### Changed

- Dependency updates.
- Zod re-export with `tz` name (`import { tz } from "@atom-forge/rpc"`).
- Code style unification (concise imports, tab indent) across all source files.
- Pipeline middleware behavior refined: returns `undefined` if no middleware matches.

---

## [0.1.0] - 2025-xx-xx

Initial implementation: type-safe RPC framework with middleware support, Zod validation, file uploads and progress tracking.
