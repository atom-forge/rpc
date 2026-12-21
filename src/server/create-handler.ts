import {Packr} from "msgpackr";
import {RPC_ERROR_KEY, RPC_REQUEST_HEADER} from "../util/constants.js";
import {pipeline} from "../util/pipeline.js";
import {getMiddlewares} from "./middleware.js";
import {ServerContext} from "./server-context.js";
import type {ApiDefinition, RpcMethodImplementationDescriptor, ServerMiddleware,} from "./types.js";
import {camelToKebabCase} from "../util/string.js";

const packr = new Packr({structuredClone: true, useRecords: true});
// POST.query: the client moves long query arguments into the body (URL length limits).
const acceptedRequests = ["GET.query", "GET.get", "POST.command", "POST.query"];
const acceptedMethods = ["GET", "POST"];
/** Statuses that must not carry a response body (Response constructor rejects them). */
const nullBodyStatuses = new Set([204, 205, 304]);

/** Headers the Rpc client may send; allowed in CORS preflights unless `cors.allowHeaders` overrides them. */
const defaultCorsAllowHeaders = ["content-type", "accept", RPC_REQUEST_HEADER];
/** Response headers exposed to cross-origin callers by default. */
const defaultCorsExposeHeaders = ["x-atom-forge-rpc-exec-time"];

/** Cross-origin access configuration for `createHandler`. */
export type RpcCorsOptions = {
	/** Allowed origins: an exact origin, a list, `"*"` (any origin), or a predicate. */
	origin: string | string[] | ((origin: string) => boolean);
	/** Allow cookies / credentials (`Access-Control-Allow-Credentials: true`). Default `false`. */
	credentials?: boolean;
	/** Request headers allowed in preflights. Default: `content-type`, `accept`, `x-atom-forge-rpc`. */
	allowHeaders?: string[];
	/** Response headers readable by the caller. Default: `x-atom-forge-rpc-exec-time`. */
	exposeHeaders?: string[];
	/** Preflight cache duration in seconds (`Access-Control-Max-Age`). */
	maxAge?: number;
};

/** Adds `value` to the `Vary` header unless it is already covered. */
function appendVary(headers: Headers, value: string): void {
	const vary = headers.get("Vary");
	if (!vary) headers.set("Vary", value);
	else if (!vary.split(",").some((v) => v.trim().toLowerCase() === value.toLowerCase() || v.trim() === "*"))
		headers.set("Vary", `${vary}, ${value}`);
}

/** Thrown when the endpoint's Zod schema rejects the request arguments. */
class ArgumentValidationError extends Error {
	constructor(public readonly issues: unknown[]) {
		super("Invalid RPC arguments");
	}
}

/** Returns the lowercased media type essence of a Content-Type header (without parameters). */
function mediaType(header: string | null): string {
	return (header ?? "").split(";")[0]!.trim().toLowerCase();
}

function flattenApiDefinition(
	apiDefinition: ApiDefinition<any>,
): Map<string, { rpcType: string; handler: (ctx: ServerContext) => Promise<any> }> {
	const map = new Map<string, { rpcType: string; handler: (ctx: ServerContext) => Promise<any> }>();

	function traverse(obj: any, prefix: string, inheritedMiddlewares: ServerMiddleware[]) {
		const middlewares = [...inheritedMiddlewares, ...getMiddlewares<ServerMiddleware>(obj)];
		for (const key of Object.keys(obj)) {
			const value = obj[key];
			if (!value || typeof value !== "object") continue;
			const fullKey = prefix ? `${prefix}.${camelToKebabCase(key)}` : camelToKebabCase(key);
			if ("rpcType" in value) {
				if (map.has(fullKey))
					throw new Error(
						`[rpc] Duplicate RPC path "${fullKey}": two endpoint names map to the same kebab-case path (e.g. getUserID and getUserId).`,
					);
				const {rpcType, implementation, zodSchema} = value as RpcMethodImplementationDescriptor<any, any, any>;
				const methodMiddlewares = [...middlewares, ...getMiddlewares<ServerMiddleware>(value)];
				const handler = (ctx: ServerContext) =>
					pipeline(ctx, ...methodMiddlewares, async (ctx) => {
						let args = ctx.getArgs();
						if (zodSchema) {
							// Only argument validation maps to INVALID_ARGUMENT; a ZodError thrown by
							// the implementation itself is an internal error.
							const parsed = await zodSchema.safeParseAsync(args);
							if (!parsed.success) throw new ArgumentValidationError(parsed.error.issues);
							args = parsed.data;
						}
						return (implementation as (args: any, ctx: ServerContext) => Promise<any>)(args, ctx);
					});
				map.set(fullKey, {rpcType, handler});
			} else {
				traverse(value, fullKey, middlewares);
			}
		}
	}

	traverse(apiDefinition, "", []);
	return map;
}

export type RpcHandler = {
	match(request: Request): boolean;
	handle(request: Request): Promise<Response>;
};

/**
 * Creates a handler for processing RPC requests.
 *
 * @param apiDefinition - The API definition object.
 * @param prefix - The URL path prefix where the RPC handler is mounted (e.g. `/rpc`).
 * @param options
 * @param options.createServerContext - Factory for a custom `ServerContext` subclass.
 * @param options.csrfProtection - When `true` (default), multipart commands must carry the
 *   `x-atom-forge-rpc` header, which the client adds automatically. Set to `false` only when
 *   non-RPC clients (e.g. plain HTML forms) must post multipart data and you protect against CSRF otherwise.
 * @param options.maxBodySize - Maximum JSON/MessagePack command body size in bytes (default 1 MiB).
 * @param options.maxUploadSize - Maximum multipart (file upload) body size in bytes (default 100 MiB).
 * @param options.onError - Called for unhandled endpoint errors instead of the default `console.error` logging.
 *   Receives the `correlationId` that is also returned to the client.
 * @param options.cors - Enables cross-origin access: answers `OPTIONS` preflights and adds
 *   `Access-Control-*` headers for allowed origins. Without it, `OPTIONS` requests get `405`.
 */
export function createHandler(
	apiDefinition: ApiDefinition<any>,
	prefix: string,
	options?: {
		createServerContext?: (args: any, request: Request) => ServerContext;
		csrfProtection?: boolean;
		maxBodySize?: number;
		maxUploadSize?: number;
		onError?: (error: unknown, ctx: ServerContext, correlationId: string) => void;
		cors?: RpcCorsOptions;
	},
): RpcHandler {
	const cors = options?.cors;
	const csrfProtection = options?.csrfProtection ?? true;
	const maxBodySize = options?.maxBodySize ?? 1024 * 1024;
	const maxUploadSize = options?.maxUploadSize ?? 100 * 1024 * 1024;
	const onError =
		options?.onError ||
		((error: unknown, _ctx: ServerContext, correlationId: string) =>
			console.error(`[rpc] Unhandled error in RPC handler (correlationId: ${correlationId}):`, error));
	const endpointMap = flattenApiDefinition(apiDefinition);
	const createServerContext =
		options?.createServerContext ||
		((args: any, request: Request) => new ServerContext(args, request));
	const normalizedPrefix = (prefix.startsWith("/") ? prefix : "/" + prefix).replace(/\/$/, "");

	function matchesPath(pathname: string): boolean {
		// Match the prefix on a segment boundary: "/rpc" must not match "/rpcx" or "/rpc-admin".
		return pathname === normalizedPrefix || pathname.startsWith(normalizedPrefix + "/");
	}

	function match(request: Request): boolean {
		return matchesPath(new URL(request.url).pathname);
	}

	function corsOrigin(request: Request): string | undefined {
		const origin = request.headers.get("Origin");
		if (!cors || !origin) return undefined;
		const allowed = cors.origin;
		if (allowed === "*") return origin;
		if (typeof allowed === "function") return allowed(origin) ? origin : undefined;
		return (Array.isArray(allowed) ? allowed : [allowed]).includes(origin) ? origin : undefined;
	}

	function applyCors(request: Request, response: Response): Response {
		if (!cors) return response;
		appendVary(response.headers, "Origin");
		const origin = corsOrigin(request);
		if (!origin) return response;
		const credentials = cors.credentials ?? false;
		// "*" cannot be combined with credentials, so the matched origin is reflected instead.
		response.headers.set(
			"Access-Control-Allow-Origin",
			cors.origin === "*" && !credentials ? "*" : origin,
		);
		if (credentials) response.headers.set("Access-Control-Allow-Credentials", "true");
		const expose = cors.exposeHeaders ?? defaultCorsExposeHeaders;
		if (expose.length) response.headers.set("Access-Control-Expose-Headers", expose.join(", "));
		return response;
	}

	function preflight(request: Request): Response {
		if (!corsOrigin(request)) return new Response("CORS origin not allowed", {status: 403});
		const headers = new Headers({
			"Access-Control-Allow-Methods": acceptedMethods.join(", "),
			"Access-Control-Allow-Headers": (cors!.allowHeaders ?? defaultCorsAllowHeaders).join(", "),
		});
		if (cors!.maxAge !== undefined) headers.set("Access-Control-Max-Age", String(Math.floor(cors!.maxAge)));
		return new Response(null, {status: 204, headers});
	}

	async function handle(request: Request): Promise<Response> {
		if (cors && request.method === "OPTIONS" && matchesPath(new URL(request.url).pathname))
			return applyCors(request, preflight(request));
		return applyCors(request, await handleRpc(request));
	}

	async function handleRpc(request: Request): Promise<Response> {
		const pathname = new URL(request.url).pathname;
		if (!matchesPath(pathname))
			return new Response("RPC method not found", {status: 404});

		if (!acceptedMethods.includes(request.method))
			return new Response("Method not allowed", {status: 405});

		const path = pathname.slice(normalizedPrefix.length).replace(/^\//, "");
		if (!path)
			return new Response("RPC method not found", {status: 404});

		const entry = endpointMap.get(path);
		if (!entry)
			return new Response("RPC method not found", {status: 404});

		const {rpcType, handler: rpcHandler} = entry;
		if (!acceptedRequests.includes(request.method + "." + rpcType))
			return new Response(
				`RPC type ${rpcType} not allowed for ${request.method} requests`,
				{status: 405},
			);

		let args: any;

		try {
			switch (rpcType) {
				case "get":
					args = parseGet(new URL(request.url));
					break;
				case "query":
					if (request.method === "POST") {
						const requestContentType = mediaType(request.headers.get("Content-Type"));
						if (requestContentType === "application/json")
							args = parseCommandJson(await readBody(request, maxBodySize));
						else if (requestContentType === "application/msgpack")
							args = parseCommandMsgpackr(await readBody(request, maxBodySize));
						else
							return new Response(`Unsupported Content-Type: ${requestContentType || "(none)"}`, {status: 415});
					} else {
						args = parseQuery(new URL(request.url));
					}
					break;
				case "command":
					// Compare the exact media type: substring matching would accept CORS-safelisted
					// types such as `text/plain; x=application/json`, which skip the preflight.
					const requestContentType = mediaType(request.headers.get("Content-Type"));
					if (requestContentType === "multipart/form-data") {
						if (csrfProtection && !request.headers.has(RPC_REQUEST_HEADER))
							return new Response(`Missing ${RPC_REQUEST_HEADER} header`, {status: 403});
						args = await parseCommandMultipartFormData(request, maxUploadSize);
					} else if (requestContentType === "application/json") {
						args = parseCommandJson(await readBody(request, maxBodySize));
					} else if (requestContentType === "application/msgpack") {
						args = parseCommandMsgpackr(await readBody(request, maxBodySize));
					} else {
						return new Response(`Unsupported Content-Type: ${requestContentType || "(none)"}`, {status: 415});
					}
					break;
			}
		} catch (e) {
			if (e instanceof PayloadTooLargeError)
				return new Response(e.message, {status: 413});
			if (e instanceof ParseError)
				return new Response(e.message, {status: 400});
			console.error("[rpc] Unexpected error during request parsing:", e);
			return new Response("Internal server error", {status: 500});
		}

		const ctx = createServerContext(args, request);

		try {
			const result = await rpcHandler(ctx);
			return makeResponse(result, ctx, request);
		} catch (e) {
			if (e instanceof ArgumentValidationError) {
				ctx.cache.set(0);
				try {
					return makeResponse({[RPC_ERROR_KEY]: "INVALID_ARGUMENT", issues: e.issues}, ctx, request);
				} catch (e2) {
					return internalErrorResponse(e2, ctx, request);
				}
			}
			return internalErrorResponse(e, ctx, request);
		}
	}

	function internalErrorResponse(error: unknown, ctx: ServerContext, request: Request): Response {
		const correlationId = crypto.randomUUID();
		try {
			onError(error, ctx, correlationId);
		} catch (logError) {
			console.error("[rpc] onError callback failed:", logError);
		}
		const body = {[RPC_ERROR_KEY]: "INTERNAL_ERROR", correlationId};
		try {
			// Negotiate the format like any other response and keep headers/cookies set by middleware.
			ctx.cache.set(0);
			ctx.status.serverError();
			return makeResponse(body, ctx, request);
		} catch {
			const prefersJson = request.headers.get("Accept")?.includes("application/json");
			return new Response(
				(prefersJson ? JSON.stringify(body) : new Uint8Array(packr.pack(body))) as BodyInit,
				{
					status: 500,
					headers: {
						"Content-Type": prefersJson ? "application/json" : "application/msgpack",
						"Vary": "Accept",
					},
				},
			);
		}
	}

	return {match, handle};
}

function makeResponse(result: any, ctx: ServerContext, request: Request): Response {
	const prefersJson = request.headers.get("Accept")?.includes("application/json");
	const status = ctx.status.get();
	const headers = ctx.headers.response;
	headers.set("x-atom-forge-rpc-exec-time", `${ctx.elapsedTime}`);

	// The response format depends on the Accept header, so shared caches must key on it.
	appendVary(headers, "Accept");

	if (request.method === "GET" && ctx.cache.get()) {
		headers.set(
			"Cache-Control",
			`${ctx.cache.isPublic() ? "public" : "private"}, max-age=${ctx.cache.get()}`,
		);
	}

	if (nullBodyStatuses.has(status)) {
		headers.delete("Content-Type");
		return new Response(null, {headers, status});
	}

	headers.set("Content-Type", prefersJson ? "application/json" : "application/msgpack");
	const body: string | Uint8Array = prefersJson
		? JSON.stringify(result)
		: new Uint8Array(packr.pack(result));
	return new Response(body as BodyInit, {headers, status});
}

/**
 * Reads plain `$get` arguments. Keys ending in `[]` and repeated keys become arrays;
 * every value is a string.
 */
function parseGet(url: URL): Record<string, any> {
	const args: Record<string, any> = {};
	for (const key of new Set(url.searchParams.keys())) {
		const values = url.searchParams.getAll(key);
		if (key.endsWith("[]")) args[key.slice(0, -2)] = values;
		else args[key] = values.length > 1 ? values : values[0];
	}
	return args;
}

function parseQuery(url: URL): Record<string, any> {
	let args: Record<string, any> = {};
	try {
		const argsParam = url.searchParams.get("args");
		if (argsParam)
			args = packr.unpack(Buffer.from(argsParam, "base64url")) as Record<string, any>;
	} catch (e) {
		throw new ParseError("Invalid msgpackr body");
	}
	return args;
}

/**
 * Reads the request body, rejecting it with `PayloadTooLargeError` once it exceeds `limit` bytes.
 * Checks `Content-Length` first, then counts streamed bytes (the header may be absent or wrong).
 */
async function readBody(request: Request, limit: number): Promise<Uint8Array> {
	const declared = Number(request.headers.get("Content-Length"));
	if (Number.isFinite(declared) && declared > limit) throw new PayloadTooLargeError(limit);
	if (!request.body) return new Uint8Array(0);

	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	while (true) {
		const {done, value} = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > limit) {
			await reader.cancel().catch(() => {});
			throw new PayloadTooLargeError(limit);
		}
		chunks.push(value);
	}
	const buffer = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		buffer.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return buffer;
}

function parseCommandMsgpackr(buffer: Uint8Array): Record<string, any> {
	try {
		return buffer.length > 0 ? packr.unpack(buffer) || {} : {};
	} catch (e) {
		throw new ParseError("Invalid msgpackr body");
	}
}

function parseCommandJson(buffer: Uint8Array): Record<string, any> {
	try {
		const text = new TextDecoder().decode(buffer);
		return text ? JSON.parse(text) || {} : {};
	} catch (e) {
		throw new ParseError("Invalid JSON body");
	}
}

async function parseCommandMultipartFormData(request: Request, limit: number): Promise<Record<string, any>> {
	let args: Record<string, any> = {};
	const body = await readBody(request, limit);
	let formData: FormData;
	try {
		formData = await new Response(body as BodyInit, {
			headers: {"Content-Type": request.headers.get("Content-Type") || ""},
		}).formData();
	} catch (e) {
		throw new ParseError("Invalid multipart body");
	}
	const argsBlob = formData.get("args");
	if (argsBlob instanceof Blob) {
		const buffer = new Uint8Array(await argsBlob.arrayBuffer());
		// Some runtimes (e.g. Node.js) may not preserve the MIME type of blobs in
		// multipart form data. Fall back to msgpack since that is what the client sends.
		const argsType = argsBlob.type || "application/msgpack";
		switch (argsType) {
			case "application/json":
				try {
					args = JSON.parse(new TextDecoder().decode(buffer)) || {};
				} catch (e) {
					throw new ParseError("Invalid JSON in args blob");
				}
				break;
			case "application/msgpack":
				try {
					args = packr.unpack(buffer) || {};
				} catch (e) {
					throw new ParseError("Invalid msgpack in args blob");
				}
				break;
			default:
				throw new ParseError(`Unsupported args type: ${argsType}`);
		}
	}

	const keys = new Set<string>();
	formData.forEach((_, key) => keys.add(key));
	for (const key of keys) {
		if (key === "args") continue;
		if (key.endsWith("[]")) {
			args[key.substring(0, key.length - 2)] = formData.getAll(key);
		} else {
			args[key] = formData.get(key);
		}
	}
	return args;
}

class ParseError extends Error {
}

class PayloadTooLargeError extends Error {
	constructor(limit: number) {
		super(`Request body exceeds the ${limit} byte limit`);
	}
}
