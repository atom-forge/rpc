import {Packr} from "msgpackr";
import {RPC_ERROR_KEY, RPC_REQUEST_HEADER} from "../util/constants.js";
import {pipeline} from "../util/pipeline.js";
import {ClientContext, WritableClientContext} from "./client-context.js";
import {RpcResponse} from "./rpc-response.js";
import type {
    ApiClientDefinition,
    CallOptions,
    ClientMiddleware,
    ClientOptions,
    MiddlewareConfig,
    OnProgress,
    RpcTransport,
} from "./types.js";
import {camelToKebabCase} from "../util/string.js";

const rpcMethods = ["$command", "$query", "$get"];
const rpcMethodTypeMap = {
    $command: "command",
    $query: "query",
    $get: "get",
};
const packr = new Packr({structuredClone: true, useRecords: true});
type RpcType = "command" | "query" | "get";
type RequestType = "GET" | "QUERY" | "UPLOAD" | "COMMAND";
/** Default upper bound for a `$query` URL before the arguments move into a POST body. */
const DEFAULT_MAX_URL_LENGTH = 4096;
type ClientConfig = {
    baseUrl: string;
    transport?: RpcTransport;
    maxUrlLength: number;
};
type BuiltRequest = {
    request: Request;
    url: URL;
    method: "GET" | "POST";
    body: BodyInit | null;
    headers: Headers;
};

/**
 * Creates an API client and a corresponding middleware configuration object.
 *
 * @template T
 * @param {string} [baseUrl='/api'] - The base URL for the API client.
 * @param options - Optional transport (e.g. an in-process handler for SSR) and URL length limit.
 * @returns {[ApiClientDefinition<T>, MiddlewareConfig<T>]} A tuple containing the API client and the middleware config object.
 */
export function createClient<T>(
    baseUrl: string = "/api",
    options: ClientOptions = {},
): [ApiClientDefinition<T>, MiddlewareConfig<T>] {
    const config: ClientConfig = {
        baseUrl,
        transport: options.transport,
        maxUrlLength: options.maxUrlLength ?? DEFAULT_MAX_URL_LENGTH,
    };
    const middlewareMap = new Map<string, ClientMiddleware[]>();

    function createSetterProxy(path: string[]): any {
        const handler = {
            get(_: any, prop: string) {
                return createSetterProxy([...path, prop]);
            },
            set<T extends ClientMiddleware | ClientMiddleware[]>(
                _: any,
                prop: string,
                value: T,
            ): boolean {
                const keyPath = prop === "$" ? path : [...path, prop];
                const key = keyPath.map(camelToKebabCase).join(".");
                const existing = middlewareMap.get(key) || [];
                const newMiddlewares = Array.isArray(value) ? value : [value];
                middlewareMap.set(key, [...existing, ...newMiddlewares]);
                return true;
            },
        };
        return new Proxy({}, handler);
    }

    function createRecursiveProxy(pathSegments: string[] = []): any {
        return new Proxy(
            {},
            {
                get(_target, prop) {
                    if (typeof prop !== "string") return undefined;

                    const isResultRequested = rpcMethods.includes(prop);

                    if (isResultRequested) {
                        const rpcType = rpcMethodTypeMap[
                            prop as keyof typeof rpcMethodTypeMap
                            ] as RpcType;
                        const invoke = async (args: any, options: CallOptions = {}) => {
                            const ctx = new ClientContext(
                                pathSegments,
                                args,
                                rpcType,
                                options,
                            );

                            const middlewares: ClientMiddleware[] = [];
                            if (middlewareMap.has(""))
                                middlewares.push(...middlewareMap.get("")!);
                            for (let i = 1; i <= ctx.path.length; i++) {
                                const key = ctx.path.slice(0, i).map(camelToKebabCase).join(".");
                                if (middlewareMap.has(key))
                                    middlewares.push(...middlewareMap.get(key)!);
                            }

                            let returned: unknown;
                            try {
                                returned = await pipeline(ctx, ...middlewares, async (ctx) => {
                                    let result = await call(config, ctx);
                                    ctx.result = result;
                                    return result;
                                });
                            } finally {
                                ctx._dispose();
                            }

                            // The pipeline's return value wins, so a middleware can short-circuit
                            // (e.g. return a cached `RpcResponse.ok(...)`). Fall back to ctx.result
                            // for middlewares that call next() without returning its result.
                            const rpcResponse =
                                returned instanceof RpcResponse ? returned
                                    : ctx.result instanceof RpcResponse ? ctx.result
                                        : undefined;
                            if (!rpcResponse)
                                throw new TypeError(
                                    `[rpc] Client middleware for "${pathSegments.join(".")}" must return an RpcResponse (return await next(), or RpcResponse.ok(...) / RpcResponse.error(...)).`,
                                );
                            ctx.result = rpcResponse;
                            rpcResponse._attachCtx(ctx);
                            return rpcResponse;
                        };
                        invoke.request = (args: any, options: CallOptions = {}) => {
                            const ctx = new ClientContext(pathSegments, args, rpcType, options);
                            ctx._dispose(); // a built request has no call lifetime to time out
                            return buildRequest(config, ctx).request;
                        };
                        invoke.response = (response: Response) => decodeResponse(response);
                        invoke.handle = async (
                            handler: { handle(request: Request): Promise<Response> } | ((request: Request) => Promise<Response>),
                            args: any,
                            options: CallOptions = {},
                        ) => {
                            const ctx = new ClientContext(pathSegments, args, rpcType, options);
                            try {
                                const {request} = buildRequest(config, ctx);
                                const response = await sendWithTransport(handler, request);
                                (ctx as WritableClientContext)._response = response;
                                const rpcResponse = await decodeResponse(response);
                                rpcResponse._attachCtx(ctx);
                                return rpcResponse;
                            } finally {
                                ctx._dispose();
                            }
                        };
                        return invoke;
                    }

                    return createRecursiveProxy([...pathSegments, prop]);
                },
            },
        );
    }

    const api = createRecursiveProxy() as ApiClientDefinition<T>;
    const cfg = createSetterProxy([]) as MiddlewareConfig<T>;

    return [api, cfg];
}

function sendWithTransport(transport: RpcTransport, request: Request): Promise<Response> {
    return typeof transport === "function" ? transport(request) : transport.handle(request);
}

async function call(config: ClientConfig, ctx: ClientContext): Promise<RpcResponse<any, any>> {
    const {request, url, method, body, headers} = buildRequest(config, ctx);
    const onProgress = ctx.onProgress;
    const signal = ctx.abortSignal;

    try {
        // A custom transport (e.g. an in-process handler) has no network, so progress is not reported.
        const response = config.transport
            ? await sendWithTransport(config.transport, request)
            : onProgress
                ? await fetchWithXhr(url, method, body, headers, onProgress, signal)
                : await fetch(request, {
                    credentials: "include",
                    window: null,
                });
        (ctx as WritableClientContext)._response = response;
        // Decoding reads the body, which can still fail (abort, dropped connection).
        return await decodeResponse(response);
    } catch (e) {
        const message = (e as Error)?.message ?? String(e);
        if (ctx.timedOut) return RpcResponse.error("TIMEOUT", {message: `Request timed out after ${ctx.timeout}ms`});
        if (signal?.aborted || (e as Error)?.name === "AbortError")
            return RpcResponse.error("ABORTED", {message});
        return RpcResponse.error("NETWORK_ERROR", {message});
    }
}

function buildRequest(config: ClientConfig, ctx: ClientContext): BuiltRequest {
    // Work on a copy: middleware may call next() again (retry), and ctx.args must keep the files.
    const args = new Map(ctx.args);
    const uploads = new Map<string, File | File[]>();

    const isGet = ctx.rpcType === "get";
    const isQuery = ctx.rpcType === "query";
    const isCommand = ctx.rpcType === "command";

    if (isCommand) {
        args.forEach((value, key) => {
            if (
                value instanceof File ||
                (Array.isArray(value) && value.length > 0 && value.every((v: unknown) => v instanceof File))
            ) {
                uploads.set(key, value);
                args.delete(key);
            }
        });
    }

    const hasUploads = !!uploads.size;
    const pathString = ctx.path.map(camelToKebabCase).join(".");
    const url = createRpcUrl(config.baseUrl, pathString);
    const headers = ctx.request.headers;
    const requestType: RequestType = isGet
        ? "GET"
        : isQuery
            ? "QUERY"
            : hasUploads
                ? "UPLOAD"
                : "COMMAND";
    let method: "GET" | "POST" = isCommand ? "POST" : "GET";

    let body: BodyInit | null = null;

    switch (requestType) {
        case "GET":
            args.forEach((value, key) => appendGetParam(url.searchParams, key, value));
            break;
        case "QUERY":
            if (args.size > 0) {
                const packed = new Uint8Array(packr.pack(Object.fromEntries(args)));
                const encoded = encodeToBase64Url(packed);
                if (url.href.length + "?args=".length + encoded.length > config.maxUrlLength) {
                    // Too long for a URL (414 / proxy limits): send the arguments in a POST body.
                    // Such responses are not HTTP-cacheable.
                    method = "POST";
                    body = packed;
                    headers.set("Content-Type", "application/msgpack");
                } else {
                    url.searchParams.set("args", encoded);
                }
            }
            break;
        case "UPLOAD":
            // Marks the request as RPC-originated; the server requires it for multipart (CSRF protection).
            headers.set(RPC_REQUEST_HEADER, "1");
            body = new FormData();
            if (args.size > 0) {
                const argsObj = Object.fromEntries(args);
                body.append(
                    "args",
                    new Blob([new Uint8Array(packr.pack(argsObj))], {
                        type: "application/msgpack",
                    }),
                );
            }
            for (let key of uploads.keys()) {
                const file = uploads.get(key);
                if (Array.isArray(file)) {
                    for (const f of file) {
                        body.append(key.endsWith("[]") ? key : `${key}[]`, f, f.name);
                    }
                } else if (file) {
                    body.append(key, file, file.name);
                }
            }
            break;
        case "COMMAND":
            body = new Uint8Array(packr.pack(Object.fromEntries(args)));
            headers.set("Content-Type", "application/msgpack");
            break;
    }

    return {
        request: new Request(url, {
            method,
            headers,
            body,
            signal: ctx.abortSignal,
        }),
        url,
        method,
        body,
        headers,
    };
}

async function decodeResponse(response: Response): Promise<RpcResponse<any, any>> {

    const buffer = await response.arrayBuffer();

    if (buffer.byteLength === 0) {
        if (response.ok) return RpcResponse.ok(null);
        return RpcResponse.error(`HTTP:${response.status}`, null);
    }

    let unpacked: any;
    try {
        unpacked = packr.unpack(new Uint8Array(buffer));
    } catch {
        try {
            unpacked = JSON.parse(new TextDecoder().decode(buffer));
        } catch {
            unpacked = null;
        }
    }

    const errorCode = unpacked?.[RPC_ERROR_KEY];
    if (errorCode) {
        const {[RPC_ERROR_KEY]: _, ...rest} = unpacked;
        return RpcResponse.error(errorCode, rest);
    }

    if (!response.ok) {
        return RpcResponse.error(`HTTP:${response.status}`, unpacked);
    }

    return RpcResponse.ok(unpacked);
}

function createRpcUrl(baseUrl: string, pathString: string): URL {
    const base = baseUrl.replace(/\/$/, "");
    const path = pathString ? `${base}/${pathString}` : base;
    const origin =
        typeof window !== "undefined" && typeof window.document !== "undefined"
            ? window.location.origin
            : "http://localhost";
    return new URL(path, origin);
}

/**
 * Encodes one `$get` argument as plain query parameters. Arrays are sent as repeated `key[]`
 * parameters (so a single-element array stays an array on the server); structured values are
 * rejected because they cannot be represented as text — use `$query` for those.
 */
function appendGetParam(params: URLSearchParams, key: string, value: unknown): void {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
        const arrayKey = key.endsWith("[]") ? key : `${key}[]`;
        for (const item of value) {
            if (item === undefined || item === null) continue;
            params.append(arrayKey, toGetValue(key, item));
        }
        return;
    }
    params.set(key, toGetValue(key, value));
}

function toGetValue(key: string, value: unknown): string {
    if (value instanceof Date) return value.toISOString();
    switch (typeof value) {
        case "string":
        case "number":
        case "boolean":
        case "bigint":
            return String(value);
        default:
            throw new TypeError(
                `[rpc] $get argument "${key}" must be a string, number, boolean, bigint, Date, or an array of those; use $query for structured data.`,
            );
    }
}

/**
 * Fetch with XMLHttpRequest for progress tracking and AbortSignal support
 */
function fetchWithXhr(
    url: URL,
    method: "GET" | "POST",
    body: BodyInit | null,
    headers: Headers,
    onProgress?: OnProgress,
    signal?: AbortSignal,
): Promise<Response> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();

        // Reject immediately when the signal is already aborted
        if (signal?.aborted) {
            reject(new DOMException("Request aborted", "AbortError"));
            return;
        }

        // Abort the XHR when the signal fires
        const abortHandler = () => {
            xhr.abort();
            reject(new DOMException("Request aborted", "AbortError"));
        };

        signal?.addEventListener("abort", abortHandler);

        if (onProgress) {
            if (method === "POST" && body) {
                xhr.upload.addEventListener("progress", (e) => {
                    if (e.lengthComputable)
                        onProgress({
                            loaded: e.loaded,
                            total: e.total,
                            percent: Math.round((e.loaded / e.total) * 100),
                            phase: "upload",
                        });
                });
            }
            xhr.addEventListener("progress", (e) => {
                if (e.lengthComputable)
                    onProgress({
                        loaded: e.loaded,
                        total: e.total,
                        percent: Math.round((e.loaded / e.total) * 100),
                        phase: "download",
                    });
            });
        }

        xhr.addEventListener("load", () => {
            signal?.removeEventListener("abort", abortHandler);
            const headers = new Headers();
            const headerMap = xhr.getAllResponseHeaders();
            headerMap.trim().split(/[\r\n]+/).forEach(line => {
                const separatorIndex = line.indexOf(':');
                if (separatorIndex > 0) {
                    const key = line.substring(0, separatorIndex).trim();
                    const value = line.substring(separatorIndex + 1).trim();
                    headers.append(key, value);
                }
            });
            resolve(
                new Response(xhr.response, {
                    status: xhr.status,
                    statusText: xhr.statusText,
                    headers,
                }),
            );
        });

        xhr.addEventListener("error", () => {
            signal?.removeEventListener("abort", abortHandler);
            reject(new Error("Network error"));
        });

        xhr.addEventListener("abort", () => {
            signal?.removeEventListener("abort", abortHandler);
            reject(new DOMException("Request aborted", "AbortError"));
        });

        xhr.open(method, url);
        // Match fetch's `credentials: "include"` so cookies are sent cross-origin too.
        xhr.withCredentials = true;
        headers.forEach((value, key) => {
            xhr.setRequestHeader(key, value);
        });
        xhr.responseType = "arraybuffer";
        xhr.send(body as XMLHttpRequestBodyInit | null);
    });
}

/**
 * Encodes the given binary data into a Base64 URL-safe string.
 *
 * This method converts the provided binary data into a standard Base64 string,
 * then makes it URL-safe by replacing `+` with `-`, `/` with `_`, and removing
 * any padding characters (`=`) from the end.
 *
 * @param {Uint8Array} data - The input binary data to be encoded as a Base64 URL-safe string.
 * @return {string} The Base64 URL-safe encoded string representation of the input data.
 */
function encodeToBase64Url(data: Uint8Array): string {
    const binStr = Array.from(data)
        .map((b) => String.fromCharCode(b))
        .join("");
    const base64 = btoa(binStr);
    return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
