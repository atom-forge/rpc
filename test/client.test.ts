import {afterEach, beforeEach, describe, it} from "node:test";
import assert from "node:assert/strict";
import {clientLogger, createClient, createHandler, makeClientMiddleware, rpc, RpcResponse} from "../dist/index.js";

const api = {
	posts: {
		get: rpc.query(async ({id}: {id: number}) => ({id})),
		upload: rpc.command(async ({files}: {files: File[]}) => files.map((f) => f.name)),
	},
};
const handler = createHandler(api, "/rpc");

const realFetch = globalThis.fetch;
let fetchCalls = 0;
beforeEach(() => {
	fetchCalls = 0;
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		fetchCalls++;
		return handler.handle(input as Request);
	}) as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = realFetch;
});

describe("client middleware", () => {
	it("runs global, group, and endpoint middleware in order", async () => {
		const [client, cfg] = createClient<typeof api>("/rpc");
		const order: string[] = [];
		const mark = (name: string) => makeClientMiddleware(async (_ctx, next) => {
			order.push(name);
			return next();
		});
		cfg.$ = mark("global");
		cfg.posts.$ = mark("group");
		cfg.posts.get = mark("endpoint");
		const res = await client.posts.get.$query({id: 1});
		assert.deepEqual(res.result, {id: 1});
		assert.deepEqual(order, ["global", "group", "endpoint"]);
	});

	it("lets a middleware short-circuit with its own RpcResponse", async () => {
		const [client, cfg] = createClient<typeof api>("/rpc");
		cfg.$ = makeClientMiddleware(async () => RpcResponse.ok({id: 99}));
		const res = await client.posts.get.$query({id: 1});
		assert.equal(fetchCalls, 0);
		assert.ok(res.isOK());
		assert.deepEqual(res.result, {id: 99});
		assert.equal(res.ctx.result, res);
	});

	it("still works when a middleware forgets to return next()", async () => {
		const [client, cfg] = createClient<typeof api>("/rpc");
		cfg.$ = makeClientMiddleware(async (_ctx, next) => {
			await next();
		});
		const res = await client.posts.get.$query({id: 2});
		assert.deepEqual(res.result, {id: 2});
	});

	it("throws a clear error when no RpcResponse is produced", async () => {
		const [client, cfg] = createClient<typeof api>("/rpc");
		cfg.$ = makeClientMiddleware(async () => ({not: "a response"}));
		await assert.rejects(client.posts.get.$query({id: 1}), /must return an RpcResponse/);
	});

	it("clientLogger passes short-circuited responses through", async () => {
		const [client, cfg] = createClient<typeof api>("/rpc");
		const log = {groupCollapsed: console.groupCollapsed, log: console.log, groupEnd: console.groupEnd};
		console.groupCollapsed = console.log = console.groupEnd = () => {};
		try {
			cfg.$ = [clientLogger("/rpc"), makeClientMiddleware(async () => RpcResponse.ok({id: 7}))];
			const res = await client.posts.get.$query({id: 1});
			assert.deepEqual(res.result, {id: 7});
		} finally {
			Object.assign(console, log);
		}
	});
});

describe("file uploads", () => {
	it("sends file arrays as multipart with the RPC header", async () => {
		const [client] = createClient<typeof api>("/rpc");
		const request = client.posts.upload.$command.request({files: [new File(["a"], "a.txt"), new File(["b"], "b.txt")]});
		assert.equal(request.headers.get("x-atom-forge-rpc"), "1");
		const res = await client.posts.upload.$command({files: [new File(["a"], "a.txt"), new File(["b"], "b.txt")]});
		assert.deepEqual(res.result, ["a.txt", "b.txt"]);
	});
});

describe("network errors", () => {
	it("reports NETWORK_ERROR when fetch fails", async () => {
		globalThis.fetch = (async () => {
			throw new TypeError("offline");
		}) as typeof fetch;
		const [client] = createClient<typeof api>("/rpc");
		const res = await client.posts.get.$query({id: 1});
		assert.ok(res.isError("NETWORK_ERROR"));
		assert.equal(res.result.message, "offline");
	});
});
