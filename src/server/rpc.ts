import {z} from "zod";
import {invalidArgument, internalError, permissionDenied} from "./errors.js";
import {RPC_ERROR_KEY} from "../util/constants.js";
import {addMiddleware} from "./middleware.js";
import type {ServerContext} from "./server-context.js";
import type {RpcMethodImplementationDescriptor, ServerMiddleware} from "./types.js";

type RpcType = "query" | "command" | "get";

export function rpcFactory<
	SERVER_CONTEXT extends ServerContext = ServerContext,
>() {
	function makeDescriptor<Type extends RpcType, ARGS, RET, INPUT = ARGS>(
		rpcType: Type,
		implementation: (args: ARGS, ctx: SERVER_CONTEXT) => RET | Promise<RET>,
		zodSchema?: z.ZodType<ARGS, INPUT>,
		middleware?: ServerMiddleware | ServerMiddleware[],
	): RpcMethodImplementationDescriptor<ARGS, RET, Type, INPUT> {
		const descriptor: RpcMethodImplementationDescriptor<ARGS, RET, Type, INPUT> = {
			rpcType,
			implementation: implementation as (args: ARGS) => RET | Promise<RET>,
			...(zodSchema && {zodSchema}),
		};
		return middleware ? addMiddleware(descriptor, middleware) : descriptor;
	}

	function makeZodMethodSet<TArgsSchema extends Record<string, z.ZodTypeAny>>(
		schemaDef: TArgsSchema,
		middleware?: ServerMiddleware | ServerMiddleware[],
	) {
		const schema = z.object(schemaDef);
		type InferredArgs = z.output<typeof schema>;
		type InputArgs = z.input<typeof schema>;
		return {
			query: <TRet>(impl: (args: InferredArgs, ctx: SERVER_CONTEXT) => TRet | Promise<TRet>) =>
				makeDescriptor<"query", InferredArgs, TRet, InputArgs>("query", impl, schema, middleware),
			command: <TRet>(impl: (args: InferredArgs, ctx: SERVER_CONTEXT) => TRet | Promise<TRet>) =>
				makeDescriptor<"command", InferredArgs, TRet, InputArgs>("command", impl, schema, middleware),
			get: <TRet>(impl: (args: InferredArgs, ctx: SERVER_CONTEXT) => TRet | Promise<TRet>) =>
				makeDescriptor<"get", InferredArgs, TRet, InputArgs>("get", impl, schema, middleware),
		};
	}

	return {
		query: <ARGS, RET>(impl: (args: ARGS, ctx: SERVER_CONTEXT) => RET | Promise<RET>) =>
			makeDescriptor("query", impl),
		command: <ARGS, RET>(impl: (args: ARGS, ctx: SERVER_CONTEXT) => RET | Promise<RET>) =>
			makeDescriptor("command", impl),
		get: <ARGS, RET>(impl: (args: ARGS, ctx: SERVER_CONTEXT) => RET | Promise<RET>) =>
			makeDescriptor("get", impl),

		middleware(mw: ServerMiddleware | ServerMiddleware[]) {
			return {
				on<TARGET>(target: TARGET) {
					addMiddleware(target, mw);
					return target;
				},
				query: <ARGS, RET>(impl: (args: ARGS, ctx: SERVER_CONTEXT) => RET | Promise<RET>) =>
					makeDescriptor("query", impl, undefined, mw),
				command: <ARGS, RET>(impl: (args: ARGS, ctx: SERVER_CONTEXT) => RET | Promise<RET>) =>
					makeDescriptor("command", impl, undefined, mw),
				get: <ARGS, RET>(impl: (args: ARGS, ctx: SERVER_CONTEXT) => RET | Promise<RET>) =>
					makeDescriptor("get", impl, undefined, mw),
				zod: <TArgsSchema extends Record<string, z.ZodTypeAny>>(schemaDef: TArgsSchema) =>
					makeZodMethodSet(schemaDef, mw),
			};
		},

		zod: <TArgsSchema extends Record<string, z.ZodTypeAny>>(schemaDef: TArgsSchema) =>
			makeZodMethodSet(schemaDef),

		error: {
			make<TCode extends string, TResult extends Record<string, any> = Record<never, never>>(
				code: TCode,
				message?: string,
				result?: TResult,
			): {[K in typeof RPC_ERROR_KEY]: TCode} & {message?: string} & TResult {
				return {...(result ?? {}), ...(message !== undefined && {message}), [RPC_ERROR_KEY]: code} as any;
			},
			invalidArgument,
			permissionDenied,
			internalError,
		},
	};
}

export const rpc = rpcFactory();
