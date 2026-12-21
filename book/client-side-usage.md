---
title: Client-side Usage
type: chapter
---
# Client-side Usage

## `createClient`

The `createClient` function creates a new API client. The way you call an endpoint on the client (`$query` or `$get`) must match how it was defined on the server (`rpc.query` or `rpc.get`).

```typescript
import {createClient} from '@atom-forge/rpc';
import type {api} from './api';

const [client, cfg] = createClient<typeof api>('/rpc');

// If the server endpoint is defined with rpc.query:
const result = await client.posts.list.$query({page: 1});

// Command call
await client.posts.create.$command({title: 'Hello World'});
```

The generic `typeof api` supplies the contract for the client; it does not pass the server object into the browser. The returned `client` is used for endpoint calls, while `cfg` configures client middleware, as shown later in this chapter. Keep that configuration separate from the per-call options used for an individual request.

## Call Options

Every RPC method (`$command`, `$query`, `$get`) accepts an optional second argument with per-call options:

```typescript
const result = await client.posts.list.$query({page: 1}, {
	// Abort the request using an AbortController
	abortSignal: controller.signal,

	// Track upload/download progress (uses XHR internally)
	onProgress: ({loaded, total, percent, phase}) => {
		console.log(`${phase}: ${percent}%`);
	},

	// Add custom request headers for this call only
	headers: new Headers({'X-Custom-Header': 'value'}),

	// Abort after 5 seconds; the response status is then 'TIMEOUT'
	timeout: 5000,
});
```

## Client Options

`createClient` accepts an optional second argument:

```typescript
const [client, cfg] = createClient<typeof api>('/rpc', {
	// Replace fetch/XHR: a function (request) => Promise<Response>, or an object with handle()
	transport: rpcHandler,
	// $query URLs longer than this send their arguments as a POST body instead (default: 4096)
	maxUrlLength: 4096,
});
```

**Server-side rendering.** On the server, pass the `RpcHandler` (or a framework fetch such as SvelteKit's `event.fetch`) as `transport` to call endpoints in-process without an HTTP round-trip. Client middleware still runs, so forward the incoming request's cookies or authorization header with a middleware if your endpoints need them. `onProgress` is not reported with a custom transport.

```typescript
// server-only module
const [serverClient, serverCfg] = createClient<typeof api>('/rpc', {transport: rpcHandler});
serverCfg.$ = makeClientMiddleware(async (ctx, next) => {
	ctx.request.headers.set('cookie', incomingCookieHeader);
	return await next();
});
```

**Long queries.** `$query` arguments travel in the URL. When the URL would exceed `maxUrlLength`, the client sends them as a MessagePack `POST` body instead; the server accepts both. Responses to such `POST` queries are not HTTP-cached.

## Building Requests

Every RPC method also has a `.request(args, options?)` helper. It builds a Web API `Request` object with the same URL, method, headers, and body encoding as the normal client call, but does not perform a network call.

This is useful for tests that should exercise the real RPC handler without starting an HTTP server:

```typescript
const [client] = createClient<typeof api>('/rpc');
const handler = createHandler(api, '/rpc');

const request = client.posts.create.$command.request(
	{title: 'Hello'},
	{
		headers: {
			cookie: 'session=test-session',
		},
	}
);

const response = await handler.handle(request);
```

Client middlewares are not executed by `.request()`. Pass any test headers or cookies through `options.headers`.

If you want the decoded `RpcResponse`, use `.response(response)`:

```typescript
const rpcResponse = await client.posts.create.$command.response(response);
```

For the common in-process test case, `.handle(handler, args, options?)` builds the request, calls the handler, and decodes the response:

```typescript
const res = await client.posts.create.$command.handle(
	handler,
	{title: 'Hello'},
	{
		headers: {
			cookie: 'session=test-session',
		},
	}
);

if (res.isOK()) {
	console.log(res.result);
}
```

These helpers exercise request encoding, handler dispatch, server middleware, validation, and response decoding without opening a listening socket. Use `.request()` when you want to inspect the HTTP request or response separately, and `.handle()` for a concise endpoint test. They do not replace an integration test of your framework route, proxy configuration, or browser networking behavior.

## `RpcResult<T>`

A utility type that extracts the success return type from an RPC method. Useful for typing state variables or function return types without manually writing out the full response type.

```typescript
import type {RpcResult} from '@atom-forge/rpc';

// Preferred: pass the method descriptor object
type Posts = RpcResult<typeof client.posts.list>;

// Also works: pass the callable directly
type Posts = RpcResult<typeof client.posts.list.$query>;

// Example with Svelte $state
let posts = $state<RpcResult<typeof client.posts.list>>([]);
```

## `RpcResponse`

Every RPC call returns a `RpcResponse` with these members:

| Member               | Description                                                             |
|----------------------|-------------------------------------------------------------------------|
| `res.isOK()`         | `true` if the call succeeded — narrows `res.result` to the success type |
| `res.isError(code?)` | `true` if error; optionally checks a specific code                      |
| `res.status`         | `'OK'` on success, or the error code string                             |
| `res.result`         | `TSuccess` after `isOK()`, full union otherwise                         |
| `res.ctx`            | The full `ClientContext` for this call                                  |

Treat the response as the decision point for your UI or calling code. An application error means the server reported a failed operation through the RPC protocol; an HTTP error concerns the HTTP response; a network error means no server response was received. Keeping these cases distinct helps avoid presenting a connectivity problem as an input-validation error.

**Error code format:**

- Application-level errors: `'INVALID_ARGUMENT'`, `'PERMISSION_DENIED'`, custom codes, etc.
- Transport errors: `'HTTP:401'`, `'HTTP:404'`, `'HTTP:500'`, etc.
- Network errors: `'NETWORK_ERROR'`
- Cancelled requests (via `abortSignal`): `'ABORTED'`
- Timed-out requests (via `timeout`): `'TIMEOUT'`

```typescript
const res = await client.posts.create.$command({title: 'Hello'});

if (res.isOK()) {
	console.log(res.result);             // typed result
} else if (res.isError('INVALID_ARGUMENT')) {
	console.log(res.result.message);     // error details
} else if (res.isError('HTTP:401')) {
	// redirect to login
} else {
	console.log(res.status, res.result); // any other error
}

// Access context (response headers, elapsed time, etc.)
console.log(res.ctx.response?.status);
console.log(res.ctx.elapsedTime);
```

Check specific errors where the application has a useful recovery path, then retain a fallback for everything else. For example, validation errors can keep a form open, while an authentication-related HTTP error can trigger a login flow. An HTTP 200 alone is insufficient because application errors can use that same status.

## File Uploads

`$command` endpoints automatically detect `File` or `File[]` values in the arguments and switch to a `multipart/form-data` request. You can combine file uploads with regular arguments and track progress.

```typescript
// Server-side
const api = {
	posts: {
		create: rpc.command(async ({title, cover}: { title: string; cover: File }) => {
			// cover is a File object
		}),
	},
};

// Client-side
const coverFile = document.querySelector('input[type=file]').files[0];

await client.posts.create.$command(
	{title: 'Hello', cover: coverFile},
	{
		onProgress: ({percent, phase}) => console.log(`${phase}: ${percent}%`),
	}
);
```

For multiple files, use an array and suffix the key with `[]`:

```typescript
// Server-side
const api = {
	media: {
		upload: rpc.command(async ({files}: { files: File[] }) => { ...
		}),
	},
};

// Client-side
await client.media.upload.$command({'files[]': selectedFiles});
```

## `clientLogger`

`clientLogger` is a built-in client middleware that logs RPC call details to the browser console — including the request path, arguments, response, timing, and HTTP status code.

```typescript
import {createClient, clientLogger} from '@atom-forge/rpc';

const [client, cfg] = createClient<typeof api>('/rpc');
cfg.$ = clientLogger('/rpc'); // apply globally
```

## `makeClientMiddleware`

The `makeClientMiddleware` function is used to create a client-side middleware.

> [!warning] Return the middleware result
> Use `return await next()`, or save and return its result after post-processing, as shown below. The value returned by the chain is what the caller receives.

```typescript
import {makeClientMiddleware} from '@atom-forge/rpc';

const loggerMiddleware = makeClientMiddleware(async (ctx, next) => {
	console.log('Request:', ctx.path, ctx.getArgs());
	const result = await next(); // ✅ always return the result of next()
	console.log('Response:', ctx.result);
	return result;
});

// Apply middleware to all routes
cfg.$ = loggerMiddleware;
```

Assigning to `cfg.$`, a group, or an endpoint **appends** to the middleware already registered there; it does not replace it. Middleware runs from the outermost scope inward: global, then group, then endpoint, in registration order.

A middleware can also answer without calling `next()` — for example from a cache or in tests — by returning its own `RpcResponse`:

```typescript
import {makeClientMiddleware, RpcResponse} from '@atom-forge/rpc';

cfg.posts.list = makeClientMiddleware(async (ctx, next) => {
	const cached = cache.get(ctx.getArgs());
	if (cached) return RpcResponse.ok(cached); // no network request
	return await next();
});
```

The value returned by the middleware chain is what the caller receives. If a middleware calls `next()` without returning it, the client falls back to the network response; if neither yields an `RpcResponse`, the call throws a `TypeError`.
