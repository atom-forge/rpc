import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {createClient, createHandler, makeClientMiddleware, rpc} from "../dist/index.js";

const api = {
	echo: rpc.query(async (args: {text?: string}) => args.text ?? ""),
	cached: rpc.query(async (_: {}, ctx) => {
		ctx.cache.set(60);
		return 1;
	}),
	slow: rpc.query(async () => {
		await new Promise((resolve) => setTimeout(resolve, 200));
		return "late";
	}),
	errors: {
		invalid: rpc.command(async () => rpc.error.invalidArgument({"atomforge.rpc.error": "HIJACK", field: "x"})),
		custom: rpc.command(async () => rpc.error.make("CUSTOM", "msg", {"atomforge.rpc.error": "HIJACK"} as {})),
	},
};
const handler = createHandler(api, "/rpc");

describe("transport option (SSR / in-process)", () => {
	it("calls an RpcHandler in-process and runs client middleware", async () => {
		let seen = false;
		const [client, cfg] = createClient<typeof api>("/rpc", {transport: handler});
		cfg.$ = makeClientMiddleware(async (ctx, next) => {
			seen = true;
			ctx.request.headers.set("cookie", "session=1");
			return next();
		});
		const res = await client.echo.$query({text: "hi"});
		assert.equal(res.result, "hi");
		assert.equal(seen, true);
		assert.equal(res.ctx.response?.status, 200);
	});

	it("accepts a fetch-like function", async () => {
		const urls: string[] = [];
		const [client] = createClient<typeof api>("/rpc", {
			transport: (request) => {
				urls.push(new URL(request.url).pathname);
				return handler.handle(request);
			},
		});
		assert.equal((await client.echo.$query({text: "x"})).result, "x");
		assert.deepEqual(urls, ["/rpc/echo"]);
	});
});

describe("long $query arguments", () => {
	it("keeps short queries as GET", () => {
		const [client] = createClient<typeof api>("/rpc");
		assert.equal(client.echo.$query.request({text: "short"}).method, "GET");
	});

	it("moves arguments into a POST body when the URL would be too long", async () => {
		const text = "x".repeat(5000);
		const [client] = createClient<typeof api>("/rpc", {transport: handler});
		const request = client.echo.$query.request({text});
		assert.equal(request.method, "POST");
		assert.ok(request.url.length < 100);
		const res = await client.echo.$query({text});
		assert.equal(res.result, text);
	});

	it("honours maxUrlLength and does not cache POST queries", async () => {
		const [client] = createClient<typeof api>("/rpc", {maxUrlLength: 10});
		const response = await handler.handle(client.cached.$query.request({pad: 1} as {}));
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), null);
	});

	it("rejects POST queries without a supported Content-Type", async () => {
		const res = await handler.handle(new Request("http://localhost/rpc/echo", {method: "POST", body: "x"}));
		assert.equal(res.status, 415);
	});
});

describe("timeout", () => {
	it("returns TIMEOUT when the call takes too long", async () => {
		const [client] = createClient<typeof api>("/rpc", {
			transport: (request) =>
				new Promise((resolve, reject) => {
					const timer = setTimeout(() => resolve(handler.handle(request)), 200);
					request.signal.addEventListener("abort", () => {
						clearTimeout(timer);
						reject(request.signal.reason);
					});
				}),
		});
		const res = await client.slow.$query(undefined, {timeout: 20});
		assert.ok(res.isError("TIMEOUT"));
		assert.match(res.result.message, /20ms/);
	});

	it("does not fire after a fast call completes", async () => {
		const [client] = createClient<typeof api>("/rpc", {transport: handler});
		const res = await client.echo.$query({text: "ok"}, {timeout: 50});
		assert.equal(res.result, "ok");
		assert.equal(res.ctx.timedOut, false);
		await new Promise((resolve) => setTimeout(resolve, 80));
		assert.equal(res.ctx.timedOut, false);
		assert.equal(res.ctx.abortSignal?.aborted, false);
	});

	it("still honours an external abortSignal", async () => {
		const controller = new AbortController();
		controller.abort();
		const [client] = createClient<typeof api>("/rpc", {
			transport: (request) => Promise.reject(request.signal.reason ?? new DOMException("aborted", "AbortError")),
		});
		const res = await client.echo.$query({}, {timeout: 1000, abortSignal: controller.signal});
		assert.equal(res.status, "ABORTED");
	});
});

describe("error helpers", () => {
	it("do not let details override the error code", async () => {
		const [client] = createClient<typeof api>("/rpc", {transport: handler});
		assert.equal((await client.errors.invalid.$command({})).status, "INVALID_ARGUMENT");
		assert.equal((await client.errors.custom.$command({})).status, "CUSTOM");
	});
});
