import {RPC_ERROR_KEY} from "../util/constants.js";
import type {ClientContext} from "./client-context.js";

export {RPC_ERROR_KEY};

type RpcErrorKey = typeof RPC_ERROR_KEY;
type RpcErrorObject = {[K in RpcErrorKey]: string};
type ErrorShape<TCode extends string, TResult> = {[K in RpcErrorKey]: TCode} & TResult;

/** A validation issue reported by the server when Zod rejects the arguments. */
export type RpcValidationIssue = {
	code: string;
	path: PropertyKey[];
	message: string;
	[key: string]: unknown;
};

/**
 * Error shapes the framework itself can produce, regardless of what the endpoint returns.
 * `isError(code)` narrows to these when the endpoint does not declare the code itself.
 */
export type BuiltinRpcError<TCode extends string> =
	TCode extends "INVALID_ARGUMENT"
		? ErrorShape<TCode, {issues?: RpcValidationIssue[]; message?: string}>
		: TCode extends "PERMISSION_DENIED"
			? ErrorShape<TCode, {message?: string}>
			: TCode extends "INTERNAL_ERROR"
				? ErrorShape<TCode, {correlationId: string}>
				: TCode extends "NETWORK_ERROR" | "ABORTED" | "TIMEOUT"
					? ErrorShape<TCode, {message: string}>
					: ErrorShape<TCode, {[key: string]: unknown}>;

/** The error shape `isError(code)` narrows to: the endpoint's own declaration wins over the built-in one. */
type NarrowedError<TError, TCode extends string> =
	[Extract<TError, {[K in RpcErrorKey]: TCode}>] extends [never]
		? BuiltinRpcError<TCode>
		: Extract<TError, {[K in RpcErrorKey]: TCode}>;

export class RpcResponse<TSuccess, TError extends RpcErrorObject = never> {
	private readonly _status: string;
	private readonly _result: TSuccess | Omit<TError, RpcErrorKey>;
	private _ctx?: ClientContext;

	constructor(status: string, result: TSuccess | Omit<TError, RpcErrorKey>) {
		this._status = status;
		this._result = result;
	}

	isOK(): this is RpcResponse<TSuccess, never> {
		return this._status === "OK";
	}

	isError<TCode extends string>(
		code?: TCode,
	): this is RpcResponse<never, NarrowedError<TError, TCode>> {
		if (code !== undefined) return this._status === code;
		return this._status !== "OK";
	}

	getStatus(): string {
		return this._status;
	}

	get status(): string {
		return this._status;
	}

	getResult(): [TError] extends [never] ? TSuccess : TSuccess | Omit<TError, RpcErrorKey> {
		return this._result as any;
	}

	get result(): [TError] extends [never] ? TSuccess : TSuccess | Omit<TError, RpcErrorKey> {
		return this._result as any;
	}

	getCtx(): ClientContext {
		if (!this._ctx) throw new Error("ClientContext is not available on this RpcResponse");
		return this._ctx;
	}

	get ctx(): ClientContext {
		return this.getCtx();
	}

	/** @internal */
	_attachCtx(ctx: ClientContext): void {
		this._ctx = ctx;
	}

	static ok<T>(result: T): RpcResponse<T, never> {
		return new RpcResponse<T, never>("OK", result);
	}

	static error(code: string, result: unknown): RpcResponse<any, any> {
		return new RpcResponse<any, any>(code, result);
	}
}
