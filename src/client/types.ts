import {z} from "zod";
import type {Middleware} from "../util/pipeline.js";
import type {UnwrappedPromise} from "../util/types.js";
import type {ClientContext} from "./client-context.js";
import {RPC_ERROR_KEY} from "../util/constants.js";
import type {RpcResponse} from "./rpc-response.js";
import type {RpcMethodImplementationDescriptor} from "../server/types.js";
export type {RpcResponse};

type RpcErrorKey = typeof RPC_ERROR_KEY;
type RpcErrorShape = {[K in RpcErrorKey]: string};

type ExtractRpcFn<T> =
	T extends (...args: any[]) => Promise<any> ? T :
	T extends {$get: infer F} ? F :
	T extends {$query: infer F} ? F :
	T extends {$command: infer F} ? F :
	never;

export type RpcResult<T> =
	ExtractRpcFn<T> extends (...args: any[]) => Promise<infer R>
		? R extends RpcResponse<infer TSuccess, any> ? TSuccess : never
		: never;
type ExtractSuccess<R> = R extends RpcErrorShape ? never : R;
type ExtractErrors<R> = R extends RpcErrorShape ? R : never;

/**
 * Represents a middleware function that operates on the client context during
 * the execution cycle. This middleware type is used to manipulate or process
 * the client context or the result during the middleware chain.
 */
export type ClientMiddleware<RET = any> = Middleware<ClientContext, RET>;

/**
 * A callback type representing a handler for monitoring the progress of a data transfer operation.
 *
 * This type is used to track the progress of an upload or download process by providing
 * periodic updates about the amount of data transferred, the total data size, the percentage
 * completed, and the current phase of the operation (upload or download).
 *
 * @callback OnProgress
 * @param {Object} progress - The progress information of the operation.
 * @param {number} progress.loaded - The amount of data that has been transferred so far.
 * @param {number} progress.total - The total size of the data to be transferred.
 * @param {number} progress.percent - The percentage of the data transfer that has been completed.
 * @param {'upload' | 'download'} progress.phase - The current phase of the data transfer operation, either "upload" or "download".
 */
export type OnProgress = (progress: {
	loaded: number;
	total: number;
	percent: number;
	phase: "upload" | "download";
}) => void;

/**
 * Represents options that can be used to customize the behavior of a call or request.
 */
export type CallOptions = {
	/**
	 * A callback function that gets invoked to report the progress of an ongoing operation.
	 *
	 * This optional property can be used to track and handle progress updates during a process.
	 * The function typically receives information related to the current state or percentage
	 * of completion of the operation.
	 */
	onProgress?: OnProgress;
	/**
	 * An optional AbortSignal object that allows you to communicate with, or to monitor, a cancellation or abort request.
	 * Can be used to terminate an ongoing operation if the associated signal is triggered.
	 */
	abortSignal?: AbortSignal;
	/**
	 * Optional `headers` parameter that represents the HTTP headers
	 * to be sent with the request. It can include custom headers
	 * and standard headers to define how the request should be processed.
	 */
	headers?: HeadersInit;
	/**
	 * Aborts the call after this many milliseconds; the response status is then `TIMEOUT`.
	 * Can be combined with `abortSignal`.
	 */
	timeout?: number;
};

/**
 * Sends a built RPC `Request` and returns the `Response`: a function such as `fetch` or
 * SvelteKit's `event.fetch`, or an object with `handle()` such as an `RpcHandler` (in-process calls).
 */
export type RpcTransport =
	| ((request: Request) => Promise<Response>)
	| { handle(request: Request): Promise<Response> };

/** Options for `createClient`. */
export type ClientOptions = {
	/**
	 * Replaces the default `fetch`/XHR transport. Pass the server's `RpcHandler` to call it in-process
	 * during SSR, or a framework-provided fetch. Client middleware still runs; `onProgress` is not reported.
	 */
	transport?: RpcTransport;
	/**
	 * Maximum `$query` URL length in characters (default 4096). Longer queries send their arguments
	 * as a MessagePack POST body instead; those responses are not HTTP-cacheable.
	 */
	maxUrlLength?: number;
};

/** A type that can be either a single middleware or an array of them. */
type MiddlewareAssignable = ClientMiddleware | ClientMiddleware[];

/**
 * This type recursively transforms the structure of ApiClientDefinition<T>
 * into the structure needed for the middleware configuration.
 * Each branch node (group) will have a '$' property for its own middlewares,
 * and each leaf node (endpoint) will be directly assignable.
 */
type MiddlewareConfigFromApi<T> = {
	[K in keyof T]: T[K] extends | { $command: any }
		| { $query: any }
		| { $get: any } // If it's an RPC endpoint (leaf node)
		? MiddlewareAssignable // It can be assigned a middleware or array of middlewares
		: T[K] extends object // If it's a nested object (group/branch node)
			? { $?: MiddlewareAssignable } & MiddlewareConfigFromApi<T[K]> // It can have its own '$' and further nested config
			: never; // Should not happen if T is already ApiClientDefinition<OriginalT>
};

/**
 * The main middleware configuration type. It combines the global '$' with this transformed structure.
 */
export type MiddlewareConfig<T> = {
	$?: MiddlewareAssignable; // Global middleware assignment
} & MiddlewareConfigFromApi<ApiClientDefinition<T>>;

/**
 * Base interface for all RPC method descriptors.
 * @internal
 */
export interface RpcMethodDescriptor {
	rpcType: "query" | "command" | "get";
	zodSchema?: z.ZodSchema<any>;
}

/**
 *The properties are transformed to the target type, or to `never` if they need to be filtered out.
 */
type MappedApi<T> = {
	[K in keyof T]: T[K] extends RpcMethodDescriptor
		? // RPC method -> callable client method
		CallableRpcMethod<GetArgs<T[K]>, GetSuccessRet<T[K]>, GetErrorRet<T[K]>, GetRpcType<T[K]>>
		: T[K] extends object
			? T[K] extends Function | RpcMethodDescriptor
				? never
				: keyof ApiClientDefinition<T[K]> extends never // Is the mapped group empty?
					? never // Yes: drop the key (e.g. a group without endpoints)
					: ApiClientDefinition<T[K]> // No: keep the group
			: never;
};

/**
 * We collect the keys whose values are not `never`.
 */
type FilteredKeys<T> = {
	[K in keyof T]: T[K] extends never ? never : K;
}[keyof T];

/**
 * The final type only contains filtered and transformed properties.
 */
export type ApiClientDefinition<T> = Pick<
	MappedApi<T>,
	FilteredKeys<MappedApi<T>>
>;

/**
 *Extract the ARGS type from the zod schema or the implementation function.
 */
type GetArgs<T> = T extends RpcMethodImplementationDescriptor<any, any, any, infer INPUT>
	? INPUT
	: T extends { implementation: (args: infer ARGS) => any }
		? ARGS
		: never;

/**
 * The argument list of a client call: `args` may be omitted when the endpoint takes no
 * arguments or all of them are optional.
 */
type CallArgs<ARGS> = {} extends ARGS
	? [args?: ARGS, options?: CallOptions]
	: [args: ARGS, options?: CallOptions];

/**
 *  Extract the success return type (non-error returns).
 */
type GetSuccessRet<T> = T extends { implementation: (args: any) => infer R }
	? ExtractSuccess<UnwrappedPromise<R>>
	: never;

/**
 *  Extract the error return type (rpc error objects).
 */
type GetErrorRet<T> = T extends { implementation: (args: any) => infer R }
	? ExtractErrors<UnwrappedPromise<R>>
	: never;

/**
 *  Extract the RPC type ('query', 'command', 'get').
 */
type GetRpcType<T> = T extends RpcMethodDescriptor ? T["rpcType"] : never;

/**
 *  Describes the callable method that the proxy returns.
 */
type RpcCallable<ARGS, TSuccess, TError extends RpcErrorShape> = {
	(...args: CallArgs<ARGS>): Promise<RpcResponse<TSuccess, TError>>;
	request(...args: CallArgs<ARGS>): Request;
	response(response: Response): Promise<RpcResponse<TSuccess, TError>>;
	handle(
		handler: { handle(request: Request): Promise<Response> } | ((request: Request) => Promise<Response>),
		...args: CallArgs<ARGS>
	): Promise<RpcResponse<TSuccess, TError>>;
};

type CallableRpcMethod<
	ARGS,
	TSuccess,
	TError extends RpcErrorShape,
	Type extends "query" | "command" | "get",
> = Type extends "command"
	? {$command: RpcCallable<ARGS, TSuccess, TError>}
	: Type extends "query"
		? {$query: RpcCallable<ARGS, TSuccess, TError>}
		: Type extends "get"
			? {$get: RpcCallable<ARGS, TSuccess, TError>}
			: never;
