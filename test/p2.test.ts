import {afterEach, describe, it} from "node:test";
import assert from "node:assert/strict";
import {z} from "zod";
import {createClient, createHandler, makeClientMiddleware, rpc} from "../dist/index.js";
import {post} from "./helpers.ts";

const api = {
	tags: rpc.get(async (args: {tags?: string[]; one?: string; when?: string}) => args),
	upload: rpc.command(async ({file, title}: {file: File; title: string}) => ({name: file.name, title})),
	internalZod: rpc.zod({id: z.number()}).query(async () => {
		z.string().parse(42); // implementation bug, not a client mistake
		return 1;
	}),
	asyncRefine: rpc
		.zod({name: z.string().refine(async (v) => v !== "taken", "taken")})
		.command(async ({name}) => name),
	slow: rpc.query(async () => {
		await new Promise((resolve) => setTimeout(resolve, 50));
		return 1;
	}),
};
const handler = createHandler(api, "/rpc", {onError: () => {}});
const [client] = createClient<typeof api>("/rpc");

describe("$get argument encoding", () => {
	it("round-trips arrays (even single-element) and scalars", async () => {
		const res = await client.tags.$get.handle(handler, {tags: ["a"], one: "x"});
		assert.deepEqual(res.result, {tags: ["a"], one: "x"});
		const many = await client.tags.$get.handle(handler, {tags: ["a", "b"]});
		assert.deepEqual(many.result, {tags: ["a", "b"]});
	});

	it("treats repeated plain keys as arrays", async () => {
		const res = await client.tags.$get.response(await handler.handle(new Request("http://localhost/rpc/tags?one=a&one=b")));
		assert.deepEqual(res.result, {one: ["a", "b"]});
	});

	it("encodes Dates as ISO strings", async () => {
		const date = new Date("2026-01-02T03:04:05.000Z");
		const request = client.tags.$get.request({when: date as unknown as string});
		assert.equal(new URL(request.url).searchParams.get("when"), date.toISOString());
	});

	it("rejects structured values", () => {
		assert.throws(() => client.tags.$get.request({one: {nested: true} as unknown as string}), /use \$query/);
	});
});

describe("client args are not mutated", () => {
	it("keeps files in ctx.args and supports retrying next()", async () => {
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL) => handler.handle(input as Request)) as typeof fetch;
		try {
			const [c, cfg] = createClient<typeof api>("/rpc");
			let attempts = 0;
			cfg.$ = makeClientMiddleware(async (_ctx, next) => {
				attempts++;
				await next(); // first attempt, result discarded
				attempts++;
				return next(); // retry must still include the file
			});
			const file = new File(["x"], "x.txt");
			const res = await c.upload.$command({file, title: "t"});
			assert.equal(attempts, 2);
			assert.deepEqual(res.result, {name: "x.txt", title: "t"});
			assert.equal(res.ctx.getArgs().file, file);
		} finally {
			globalThis.fetch = realFetch;
		}
	});
});

describe("zod error scope", () => {
	it("reports a ZodError thrown by the implementation as INTERNAL_ERROR", async () => {
		const res = await client.internalZod.$query.handle(handler, {id: 1});
		assert.equal(res.status, "INTERNAL_ERROR");
	});

	it("still reports invalid arguments as INVALID_ARGUMENT", async () => {
		const res = await client.internalZod.$query.handle(handler, {id: "x" as unknown as number});
		assert.equal(res.status, "INVALID_ARGUMENT");
	});

	it("supports async refinements", async () => {
		assert.equal((await client.asyncRefine.$command.handle(handler, {name: "taken"})).status, "INVALID_ARGUMENT");
		assert.equal((await client.asyncRefine.$command.handle(handler, {name: "free"})).result, "free");
	});
});

describe("abort", () => {
	const realFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	it("reports ABORTED instead of NETWORK_ERROR", async () => {
		globalThis.fetch = ((input: RequestInfo | URL) =>
			new Promise((_resolve, reject) => {
				const signal = (input as Request).signal;
				signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
			})) as typeof fetch;
		const controller = new AbortController();
		const pending = client.slow.$query(undefined, {abortSignal: controller.signal});
		controller.abort();
		const res = await pending;
		assert.ok(res.isError("ABORTED"));
		assert.equal(typeof res.result.message, "string");
	});
});

describe("duplicate paths", () => {
	it("throws when two names map to the same kebab-case path", () => {
		const dup = {getUserID: rpc.query(async () => 1), getUserId: rpc.query(async () => 2)};
		assert.throws(() => createHandler(dup, "/rpc"), /Duplicate RPC path "get-user-id"/);
	});
});

describe("CORS", () => {
	const corsHandler = createHandler(api, "/rpc", {
		cors: {origin: ["https://app.example"], credentials: true, maxAge: 600},
	});
	const preflight = (origin: string) =>
		new Request("http://localhost/rpc/tags", {
			method: "OPTIONS",
			headers: {origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type"},
		});

	it("answers preflights for allowed origins", async () => {
		const res = await corsHandler.handle(preflight("https://app.example"));
		assert.equal(res.status, 204);
		assert.equal(res.headers.get("access-control-allow-origin"), "https://app.example");
		assert.equal(res.headers.get("access-control-allow-credentials"), "true");
		assert.match(res.headers.get("access-control-allow-headers") ?? "", /x-atom-forge-rpc/);
		assert.equal(res.headers.get("access-control-max-age"), "600");
	});

	it("rejects preflights from other origins", async () => {
		const res = await corsHandler.handle(preflight("https://evil.example"));
		assert.equal(res.status, 403);
		assert.equal(res.headers.get("access-control-allow-origin"), null);
	});

	it("adds CORS headers to actual responses, including errors", async () => {
		const ok = await corsHandler.handle(new Request("http://localhost/rpc/tags?one=a", {headers: {origin: "https://app.example"}}));
		assert.equal(ok.headers.get("access-control-allow-origin"), "https://app.example");
		assert.equal(ok.headers.get("access-control-expose-headers"), "x-atom-forge-rpc-exec-time");
		assert.match(ok.headers.get("vary") ?? "", /Origin/);
		const missing = await corsHandler.handle(new Request("http://localhost/rpc/nope", {headers: {origin: "https://app.example"}}));
		assert.equal(missing.status, 404);
		assert.equal(missing.headers.get("access-control-allow-origin"), "https://app.example");
	});

	it("uses * for any origin without credentials", async () => {
		const open = createHandler(api, "/rpc", {cors: {origin: "*"}});
		const res = await open.handle(new Request("http://localhost/rpc/tags", {headers: {origin: "https://x.example"}}));
		assert.equal(res.headers.get("access-control-allow-origin"), "*");
	});

	it("keeps OPTIONS disabled without cors", async () => {
		assert.equal((await handler.handle(new Request("http://localhost/rpc/tags", {method: "OPTIONS"}))).status, 405);
	});

	it("still blocks multipart without the RPC header", async () => {
		const form = new FormData();
		form.append("title", "t");
		assert.equal((await corsHandler.handle(post("upload", {origin: "https://app.example"}, form))).status, 403);
	});
});
