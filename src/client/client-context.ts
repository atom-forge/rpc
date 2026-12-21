import type {CallOptions, OnProgress} from "./types.js";

/**
 * Represents the context for a client-side operation, holding metadata and options related to the operation.
 */
export class ClientContext<RESULT = any> {
	/** A Map of custom environment variables relevant to the client context. */
	public readonly env: Map<string | symbol, any> = new Map();
	/** Signal that aborts the request: the caller's `abortSignal`, combined with `timeout` when set. */
	public readonly abortSignal?: AbortSignal;
	/** Callback receiving upload/download progress (switches the transport to XHR). */
	public readonly onProgress?: OnProgress;
	/** The call's timeout in milliseconds, if any. */
	public readonly timeout?: number;
	/** A Map object representing arguments passed to the server */
	public readonly args: Map<string, any>;
	/** The request path segments */
	public readonly path: string[];

	protected _headers: Headers;
	protected _response?: Response;

	/** The result of the operation */
	public result?: RESULT;
	/** The response */
	public get response(): Response | undefined {
		return this._response;
	}
	/** The request */
	public readonly request: { headers: Headers };
	/** The RPC type */
	public readonly rpcType: "command" | "query" | "get";

	private readonly start: number;
	private _timedOut = false;
	private _timer?: ReturnType<typeof setTimeout>;

	/** `true` when the call was aborted because its `timeout` elapsed. */
	get timedOut(): boolean {
		return this._timedOut;
	}

	/** Indicates the time elapsed since the creation of the ClientContext instance */
	get elapsedTime() {
		return performance.now() - this.start;
	}

	/**
	 * Creates a new ClientContext instance.
	 * @param path - The path segments of the RPC method.
	 * @param args - The arguments to be passed to the RPC method.
	 * @param rpcType - The type of the RPC call (command, query, or get).
	 * @param options - Optional configuration for the call.
	 */
	constructor(
		path: string[],
		args: Record<string, any> | undefined,
		rpcType: "command" | "query" | "get",
		options: CallOptions = {},
	) {
		this.start = performance.now();
		this.rpcType = rpcType;
		this.path = path;
		this.args = new Map(Object.entries(args || {}));
		const _headers = new Headers(options.headers);
		_headers.set("accept", "application/msgpack");
		this.request = {
			get headers() {
				return _headers;
			},
		};
		this._headers = _headers;
		this.onProgress = options.onProgress;
		this.timeout = options.timeout;
		this.abortSignal = options.abortSignal;
		if (options.timeout !== undefined && options.timeout > 0) {
			const controller = new AbortController();
			const external = options.abortSignal;
			if (external?.aborted) controller.abort(external.reason);
			else external?.addEventListener("abort", () => controller.abort(external.reason), {once: true});
			this._timer = setTimeout(() => {
				this._timedOut = true;
				controller.abort(new DOMException(`Request timed out after ${options.timeout}ms`, "TimeoutError"));
			}, options.timeout);
			this.abortSignal = controller.signal;
		}
	}

	/** Stops the timeout timer once the call has finished. @internal */
	_dispose(): void {
		if (this._timer !== undefined) clearTimeout(this._timer);
		this._timer = undefined;
	}

	getArgs() {
		const obj: Record<string, any> = {};
		for (const [key, value] of this.args) obj[key] = value;
		return obj;
	}
}

/** @internal */
export class WritableClientContext extends ClientContext {
	declare _response: Response | undefined;
}
