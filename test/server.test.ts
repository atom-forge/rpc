import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {z} from "zod";
import {createClient, createHandler, rpc, ServerContext} from "../dist/index.js";
import {captureErrors, pack, post} from "./helpers.ts";

class AppContext extends ServerContext {
	get user() {
		return "alice";
	}
}

const api = {
	echo: rpc.command(async (args: Record<string, unknown>) => args),
	upload: rpc.command(async ({file}: {file: File}) => ({name: file.name, size: file.size})),
	noContent: rpc.command(async (_: {}, ctx) => {
		ctx.status.noContent();
		return null;
	}),
	badStatus: rpc.query(async (_: {}, ctx) => {
		ctx.status.set(100);
		return 1;
	}),
	privateCache: rpc.query(async (_: {}, ctx) => {
		ctx.cache.set(60);
		return 1;
	}),
	publicCache: rpc.query(async (_: {}, ctx) => {
		ctx.cache.set(60, {public: true});
		return 1;
	}),
	user: rpc.query(async (_: {}, ctx) => (ctx as AppContext).user),
	boom: rpc.command(async (_: {}, ctx): Promise<{ok: true}> => {
		ctx.cookies.set("seen", "1");
		throw new Error("kaboom");
	}),
	coerced: rpc.zod({id: z.coerce.number()}).get(async ({id}) => id + 1),
	strict: rpc.zod({id: z.number()}).query(async ({id}) => id),
	getUserById: rpc.query(async () => "kebab"),
};

const handler = createHandler(api, "/rpc", {
	createServerContext: (args, request) => new AppContext(args, request),
	maxBodySize: 1024,
	maxUploadSize: 4096,
	onError: () => {},
});
const [client] = createClient<typeof api>("/rpc");

describe("exports and context", () => {
	it("supports a custom ServerContext subclass", async () => {
		const res = await client.user.$query.handle(handler);
		assert.equal(res.result, "alice");
	});

	it("maps camelCase names to kebab-case paths", async () => {
		const res = await handler.handle(new Request("http://localhost/rpc/get-user-by-id"));
		assert.equal(res.status, 200);
	});
});

describe("match()", () => {
	it("matches the prefix only on a path segment boundary", () => {
		assert.equal(handler.match(new Request("http://localhost/rpc")), true);
		assert.equal(handler.match(new Request("http://localhost/rpc/echo")), true);
		assert.equal(handler.match(new Request("http://localhost/rpcx/echo")), false);
		assert.equal(handler.match(new Request("http://localhost/rpc-admin/echo")), false);
	});

	it("handle() rejects paths outside the prefix", async () => {
		const res = await handler.handle(new Request("http://localhost/rpcx/echo", {method: "POST"}));
		assert.equal(res.status, 404);
	});
});

describe("request content types (CSRF)", () => {
	const body = pack({a: 1});

	it("rejects a command without Content-Type", async () => {
		assert.equal((await handler.handle(post("echo", {}, new Blob([body])))).status, 415);
	});

	it("rejects CORS-safelisted types that only mention a supported type", async () => {
		const json = await handler.handle(post("echo", {"content-type": "text/plain; x=application/json"}, '{"a":1}'));
		const msgpack = await handler.handle(post("echo", {"content-type": "text/plain; x=application/msgpack"}, body));
		assert.equal(json.status, 415);
		assert.equal(msgpack.status, 415);
	});

	it("accepts JSON (with parameters) and MessagePack bodies", async () => {
		const json = await handler.handle(post("echo", {"content-type": "application/json; charset=utf-8"}, '{"a":1}'));
		const msgpack = await handler.handle(post("echo", {"content-type": "application/msgpack"}, body));
		assert.equal(json.status, 200);
		assert.equal(msgpack.status, 200);
	});

	it("requires the RPC header on multipart commands", async () => {
		const form = new FormData();
		form.append("file", new File(["x"], "x.txt"));
		assert.equal((await handler.handle(post("upload", {}, form))).status, 403);
	});

	it("lets the client upload files", async () => {
		const res = await client.upload.$command.handle(handler, {file: new File(["hello"], "a.txt")});
		assert.ok(res.isOK());
		assert.deepEqual(res.result, {name: "a.txt", size: 5});
	});

	it("allows plain multipart when csrfProtection is disabled", async () => {
		const open = createHandler(api, "/rpc", {csrfProtection: false});
		const form = new FormData();
		form.append("file", new File(["x"], "x.txt"));
		assert.equal((await open.handle(post("upload", {}, form))).status, 200);
	});

	it("returns 400 for a malformed multipart body", async () => {
		const res = await handler.handle(
			post("upload", {"content-type": "multipart/form-data; boundary=zzz", "x-atom-forge-rpc": "1"}, "garbage"),
		);
		assert.equal(res.status, 400);
	});
});

describe("body size limits", () => {
	it("rejects oversized JSON/MessagePack bodies with 413", async () => {
		const big = pack({data: "x".repeat(2000)});
		const res = await handler.handle(post("echo", {"content-type": "application/msgpack"}, big));
		assert.equal(res.status, 413);
	});

	it("rejects oversized bodies even without Content-Length", async () => {
		const chunk = new Uint8Array(600);
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(chunk);
				controller.enqueue(chunk);
				controller.close();
			},
		});
		const request = new Request("http://localhost/rpc/echo", {
			method: "POST",
			headers: {"content-type": "application/json"},
			body: stream,
			duplex: "half",
		} as RequestInit);
		assert.equal((await handler.handle(request)).status, 413);
	});

	it("rejects oversized uploads with 413", async () => {
		const res = await client.upload.$command.handle(handler, {file: new File([new Uint8Array(5000)], "big.bin")});
		assert.equal(res.status, "HTTP:413");
	});
});

describe("response status", () => {
	it("sends 204 without a body", async () => {
		const res = await handler.handle(client.noContent.$command.request({}));
		assert.equal(res.status, 204);
		assert.equal((await res.arrayBuffer()).byteLength, 0);
		assert.ok((await client.noContent.$command.handle(handler, {})).isOK());
	});

	it("rejects statuses outside 200-599", async () => {
		const res = await client.badStatus.$query.handle(handler);
		assert.equal(res.status, "INTERNAL_ERROR");
	});
});

describe("caching headers", () => {
	it("uses private caching by default and sets Vary: Accept", async () => {
		const res = await handler.handle(client.privateCache.$query.request());
		assert.equal(res.headers.get("cache-control"), "private, max-age=60");
		assert.equal(res.headers.get("vary"), "Accept");
	});

	it("uses public caching when requested", async () => {
		const res = await handler.handle(client.publicCache.$query.request());
		assert.equal(res.headers.get("cache-control"), "public, max-age=60");
	});

	it("sets Vary: Accept on commands too", async () => {
		const res = await handler.handle(client.echo.$command.request({}));
		assert.equal(res.headers.get("vary"), "Accept");
	});
});

describe("unhandled errors", () => {
	it("returns INTERNAL_ERROR in the negotiated format, keeping cookies", async () => {
		const msgpack = await handler.handle(client.boom.$command.request({}));
		assert.equal(msgpack.status, 500);
		assert.equal(msgpack.headers.get("content-type"), "application/msgpack");
		assert.match(msgpack.headers.get("set-cookie") ?? "", /seen=1/);

		const json = await handler.handle(
			post("boom", {"content-type": "application/json", accept: "application/json"}, "{}"),
		);
		assert.equal(json.headers.get("content-type"), "application/json");
		assert.equal((await json.json())["atomforge.rpc.error"], "INTERNAL_ERROR");
	});

	it("decodes the correlationId on the client", async () => {
		const res = await client.boom.$command.handle(handler, {});
		assert.ok(res.isError("INTERNAL_ERROR"));
		assert.match(res.result.correlationId, /^[0-9a-f-]{36}$/);
	});

	it("passes the correlationId to onError, or logs it by default", async () => {
		let seen: string | undefined;
		const custom = createHandler(api, "/rpc", {onError: (_e, _ctx, id) => (seen = id)});
		const res = await client.boom.$command.handle(custom, {});
		assert.ok(res.isError("INTERNAL_ERROR"));
		assert.equal(seen, res.result.correlationId);

		const plain = createHandler(api, "/rpc");
		const {result, calls} = await captureErrors(() => client.boom.$command.handle(plain, {}));
		assert.ok(result.isError("INTERNAL_ERROR"));
		assert.match(String(calls[0]?.[0]), new RegExp(result.result.correlationId));
	});
});

describe("zod validation", () => {
	it("coerces plain GET arguments", async () => {
		const res = await client.coerced.$get.handle(handler, {id: 41});
		assert.equal(res.result, 42);
	});

	it("returns INVALID_ARGUMENT with issues", async () => {
		const res = await client.strict.$query.handle(handler, {id: "x" as unknown as number});
		assert.ok(res.isError("INVALID_ARGUMENT"));
		assert.ok(Array.isArray(res.result.issues) && res.result.issues.length > 0);
	});
});
