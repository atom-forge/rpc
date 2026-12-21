---
title: Server-side Usage
type: chapter
---
# Server-side Usage

## `createHandler`

`createHandler` creates a handler object for processing RPC requests.

```typescript
import {createHandler, rpc} from '@atom-forge/rpc';

const api = {
	posts: {
		// expects $query from the client
		list: rpc.query(async ({page}, ctx) => {
			ctx.cache.set(60);
			return {posts: []};
		}),
		// expects $get from the client
		getById: rpc.get(async ({id}, ctx) => {
			return {id, title: 'Example Post'};
		}),
		// expects $command from the client
		create: rpc.command(async ({title}) => {
			// create a new post
		}),
	},
};

const rpcHandler = createHandler(api, '/rpc');
rpcHandler.match(request); // boolean — does this request belong to this handler?
rpcHandler.handle(request); // Promise<Response>
```

Use the handler as the boundary between HTTP and your endpoint implementations. In a dedicated RPC route, pass the request directly to `handle()`. When sharing a hook or middleware with other routes, use `match()` first so that unrelated requests continue through the application's normal routing.

### Custom Server Context

You can provide a custom server context factory to inject your own properties (e.g. authenticated user) into every handler:

```typescript
import {createHandler, ServerContext} from '@atom-forge/rpc';

class AppContext extends ServerContext {
	get user() {
		return this.env.get('user'); // populated by an auth middleware
	}
}

const rpcHandler = createHandler(api, '/rpc', {
	createServerContext: (args, request) => new AppContext(args, request),
});
```

### CSRF Protection

Commands only accept the `application/json`, `application/msgpack`, and `multipart/form-data` content types; the media type must match exactly (parameters such as `charset` are allowed). A request without a `Content-Type` is rejected with `415`.

JSON and MessagePack bodies cannot be sent cross-site without a CORS preflight. Multipart bodies can, so multipart commands must also carry the `x-atom-forge-rpc` header, otherwise the handler responds with `403`. The Rpc client adds this header automatically. If non-Rpc clients (for example plain HTML forms) must post multipart data, disable the check and protect against CSRF another way:

```typescript
const rpcHandler = createHandler(api, '/rpc', {csrfProtection: false});
```

### Cross-Origin Access (CORS)

By default the handler only serves same-origin callers: `OPTIONS` requests get `405` and no `Access-Control-*` headers are sent. To call the API from another origin, enable `cors`:

```typescript
const rpcHandler = createHandler(api, '/rpc', {
	cors: {
		origin: ['https://app.example.com'], // exact origin, list, '*', or (origin) => boolean
		credentials: true,                   // send cookies cross-origin
		maxAge: 600,                         // cache preflights for 10 minutes
	},
});
```

The handler then answers preflights (`204` for allowed origins, `403` otherwise) and adds `Access-Control-Allow-Origin`, `Vary: Origin`, and, when enabled, `Access-Control-Allow-Credentials` to every response, including errors. `allowHeaders` (default: `content-type`, `accept`, `x-atom-forge-rpc`) and `exposeHeaders` (default: `x-atom-forge-rpc-exec-time`) can be overridden. Your framework route must also pass `OPTIONS` requests to the handler.

### Limits and Error Reporting

```typescript
const rpcHandler = createHandler(api, '/rpc', {
	maxBodySize: 1024 * 1024,         // JSON/MessagePack command bodies (default: 1 MiB)
	maxUploadSize: 100 * 1024 * 1024, // multipart uploads (default: 100 MiB)
	onError: (error, ctx, correlationId) => logger.error({error, correlationId}),
});
```

Bodies over the limit are rejected with `413` before the endpoint runs. When an endpoint throws, the client receives `INTERNAL_ERROR` with a `correlationId` (HTTP `500`, in the negotiated format, keeping headers and cookies set so far). The same `correlationId` is passed to `onError`; without `onError` it is logged with `console.error`.

## The `rpc` object

The `rpc` object provides methods for defining your API endpoints. The method you use on the server determines how the client must call the endpoint.

* `rpc.query`: Defines a query endpoint that expects arguments encoded with MessagePack. The client must use **`$query`**.
* `rpc.get`: Defines a query endpoint that expects arguments as plain text in the URL. The client must use **`$get`**.
* `rpc.command`: Defines a command endpoint. The client must use **`$command`**.

Choose `query` for reads with structured arguments, and `get` when a plain-text URL is useful for simpler clients or integrations. Both use GET requests, so arguments travel in the URL rather than a request body. Choose `command` for operations that change state or need a body, including file uploads. These choices are part of the endpoint contract, not interchangeable client conveniences.

### `rpcFactory`

If you use a custom server context (see above), use `rpcFactory` to create a typed `rpc` instance so that `ctx` is properly typed in your handlers:

```typescript
import {rpcFactory} from '@atom-forge/rpc';

const rpc = rpcFactory<AppContext>();

const api = {
	posts: {
		list: rpc.query(async ({page}, ctx) => {
			// ctx is typed as AppContext
			const user = ctx.user;
			return {posts: []};
		}),
	},
};
```

## Server Context (`ctx`)

Every handler and server-side middleware receives a `ctx` object with the following members:

| Member                   | Description                                                                                |
|--------------------------|--------------------------------------------------------------------------------------------|
| `ctx.request`            | The standard Web API `Request` object.                                                     |
| `ctx.getArgs()`          | Returns all arguments as a plain object.                                                   |
| `ctx.args`               | The arguments as a `Map<string, any>`.                                                     |
| `ctx.cookies`            | Cookie manager: `get(name)`, `set(name, value, opts?)`, `delete(name, opts?)`, `getAll()`. |
| `ctx.headers.request`    | The incoming request headers.                                                              |
| `ctx.headers.response`   | The mutable response headers.                                                              |
| `ctx.cache.set(seconds, {public?})` | Sets the `Cache-Control` max-age for GET responses (`private` unless `public: true`). |
| `ctx.cache.get()`        | Returns the current cache duration.                                                        |
| `ctx.status.set(code)`   | Sets the HTTP response status code (200–599).                                              |
| `ctx.status.notFound()`  | Shorthand for common HTTP codes (see below).                                               |
| `ctx.env`                | A `Map<string\|symbol, any>` for passing data between middlewares.                         |
| `ctx.elapsedTime`        | Server-side elapsed time in milliseconds.                                                  |

**Status shortcuts:** `ok`, `created`, `accepted`, `noContent`, `badRequest`, `unauthorized`, `forbidden`, `notFound`, `methodNotAllowed`, `conflict`, `tooManyRequests`, `serverError`, `serviceUnavailable`, and more. For `204`, `205`, and `304` the response is sent without a body, and the client receives `null` as the result.

Context carries the data and response controls for the current call; middleware performs work around the endpoint. For example, authentication middleware can verify a session and place the user in `ctx.env`, while an endpoint or custom context accessor reads that value. Adding a `user` accessor alone does not authenticate anyone: the middleware that populates it must also be applied to the relevant endpoints.

## Caching

Rpc supports server-side caching for `GET` requests (both `rpc.query` and `rpc.get`). Set the cache duration in seconds using `ctx.cache.set()` within your endpoint implementation.

```typescript
const api = {
	posts: {
		list: rpc.query(async ({page}, ctx) => {
			ctx.cache.set(60); // Cache the response for 60 seconds
			return {posts: []};
		}),
	},
};
```

By default the response is sent with `Cache-Control: private, max-age=…`, so only the caller's browser may store it. Pass `{public: true}` when the response is identical for every caller and shared caches (CDNs, proxies) may store it:

```typescript
ctx.cache.set(300, {public: true}); // Cache-Control: public, max-age=300
```

Every response also carries `Vary: Accept`, because the same URL can return MessagePack or JSON depending on the `Accept` header.

Here, caching means setting HTTP cache policy, not storing endpoint results in an application-side cache. Only enable it when reusing the response is appropriate for the data and callers involved; personalized or sensitive reads deserve particular care.

## Error Handling

Use the built-in error helpers to return application-level errors from handlers. These always produce a `200 OK` response with the `atomforge.rpc.error` key, so the client receives a typed `RpcResponse`.

> [!warning] HTTP 200 does not guarantee application success
> Zod validation failures and errors returned by `rpc.error` normally use HTTP 200. On the client, check `res.isOK()` or `res.isError()` instead of relying only on the HTTP status.

```typescript
import {rpc} from '@atom-forge/rpc';

const api = {
	posts: {
		create: rpc.command(async ({title}, ctx) => {
			if (!ctx.env.get('user')) return rpc.error.permissionDenied();
			if (title.length < 3) return rpc.error.invalidArgument({message: 'Title too short'});
			// ...
			return {id: 1, title};
		}),
	},
};
```

Use application errors for expected failures that callers should handle, such as a rejected title or insufficient permissions. Give custom codes stable meanings so that clients can branch on the code rather than parse a human-readable message. HTTP status handling is a separate layer: the middleware examples below demonstrate rejecting a request with an explicit HTTP status instead.

Use `rpc.error.make` for custom error codes:

```typescript
return rpc.error.make('POST_ALREADY_EXISTS', 'This slug already exists', {slug: post.slug});
```

| Method                                    | Error code          | Use when                                        |
|-------------------------------------------|---------------------|-------------------------------------------------|
| `rpc.error.invalidArgument(details?)`     | `INVALID_ARGUMENT`  | Business logic validation (beyond Zod)          |
| `rpc.error.permissionDenied(details?)`    | `PERMISSION_DENIED` | Authorization failure                           |
| `rpc.error.internalError(details?)`       | `INTERNAL_ERROR`    | Handled internal failure (auto `correlationId`) |
| `rpc.error.make(code, message?, result?)` | custom              | Any custom error code                           |

`rpc.error.internalError()` is a *returned* application error: like the other helpers it is sent with HTTP `200`, and the client checks it with `res.isError('INTERNAL_ERROR')`. An *unhandled exception* produces the same code but with HTTP `500` (see [Limits and Error Reporting](#limits-and-error-reporting)). Treat the error code, not the HTTP status, as the source of truth. The error code always wins: `details` or `result` cannot override it.

## `zod` integration

Rpc has built-in support for `zod` for input validation. Install `zod` as a dependency of your project and import it directly.

If validation fails, Rpc automatically returns an application-level error (`200 OK`) with code `INVALID_ARGUMENT` and the `ZodIssue` array in the `issues` field. The handler does not run. Async refinements are supported. Only the argument validation maps to `INVALID_ARGUMENT`: a `ZodError` thrown by your own code inside the handler is treated as an unhandled error (`INTERNAL_ERROR`).

`createHandler` throws at startup if two endpoint names map to the same path (for example `getUserID` and `getUserId` both become `get-user-id`).

```typescript
// Server-side
import {rpc} from '@atom-forge/rpc';
import {z} from 'zod';

const api = {
	posts: {
		create: rpc.zod({
			title: z.string().min(3, "Title must be at least 3 characters long."),
			content: z.string().min(10),
		}).command(async ({title, content}) => {
			// This code only runs if validation passes
		}),
	},
};
```

`rpc.zod` also works with `query` and `get`:

```typescript
rpc.zod({id: z.number()}).query(async ({id}, ctx) => { ...
})
// get arguments arrive as strings: coerce non-string types
rpc.zod({id: z.coerce.number()}).get(async ({id}, ctx) => { ...
})
```

Handle validation errors on the client via `RpcResponse`:

```typescript
// Client-side
const res = await client.posts.create.$command({title: 'Hi'});
if (res.isError('INVALID_ARGUMENT')) {
	console.log(res.result.issues); // ZodIssue[]
}
```

## `makeServerMiddleware`

The `makeServerMiddleware` function is used to create server-side middleware. An optional second argument lets you attach accessor functions to the middleware, which is useful for creating reusable, self-contained middleware with helpers.

> [!warning] Return the middleware result
> Use `return await next()`, or save and return its result after post-processing. Calling `next()` without returning its result loses the handler's return value. An intentional early return may skip `next()`.

```typescript
import {makeServerMiddleware} from '@atom-forge/rpc';

const authMiddleware = makeServerMiddleware(
	async (ctx, next) => {
		const token = ctx.cookies.get('session') ?? ctx.headers.request.get('Authorization');
		const user = await verifyToken(token);
		if (!user) {
			ctx.status.unauthorized();
			return {error: 'Unauthorized'}; // ✅ early return, no next() call needed
		}
		ctx.env.set('user', user);
		return await next(); // ✅ always return the result of next()
	},
	// Optional accessors attached to the middleware function itself
	{
		isAdmin: (ctx) => ctx.env.get('user')?.role === 'admin',
	}
);
```

The accessor functions are attached directly to the middleware function object, keeping the middleware and its associated helpers co-located. Call them from within endpoint implementations by passing `ctx`:

```typescript
const api = {
	admin: {
		deletePost: rpc.middleware(authMiddleware).command(async ({id}, ctx) => {
			if (!authMiddleware.isAdmin(ctx)) {
				ctx.status.forbidden();
				return {error: 'Admin only'};
			}
			// proceed...
		}),
	},
};
```

This pattern keeps the middleware's knowledge — what constitutes an `isAdmin` check — in one place rather than repeating the logic in every endpoint.

## Applying Middleware with `rpc.middleware`

Use `rpc.middleware()` to attach one or more server middlewares to an endpoint:

```typescript
import {rpc} from '@atom-forge/rpc';
import {z} from 'zod';

// Apply middleware to a specific endpoint
const api = {
	posts: {
		create: rpc.middleware(authMiddleware).command(async ({title}) => {
			// ...
		}),
		// Combine middleware with zod validation
		update: rpc.middleware(authMiddleware).zod({
			id: z.number(),
			title: z.string(),
		}).command(async ({id, title}) => {
			// ...
		}),
	},
};
```

You can also attach middleware to any existing object with `.on()`:

```typescript
const postsApi = {
	list: rpc.query(async () => { ...
	}),
	create: rpc.command(async () => { ...
	}),
};

// Attach authMiddleware to the whole postsApi group
rpc.middleware(authMiddleware).on(postsApi);

const api = {posts: postsApi};
```
