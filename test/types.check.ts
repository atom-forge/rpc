// Compile-time type tests: checked by `tsc -p tsconfig.test.json`, never executed.
// A failing expectation shows up as a type error (or as an unused @ts-expect-error).
import {z} from "zod";
import {createClient, rpc, rpcFactory, ServerContext} from "../src/index.js";
import type {ClientMiddleware, RpcResult, ServerMiddleware} from "../src/index.js";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
function expectType<T extends true>(_?: T) {}

class AppContext extends ServerContext {
	get user() {
		return "user";
	}
}
const appRpc = rpcFactory<AppContext>();

const api = {
	withDefault: rpc.zod({n: z.number().default(5)}).query(async ({n}) => ({n})),
	coerced: rpc.zod({id: z.coerce.number()}).get(async ({id}) => id),
	noArgs: rpc.query(async () => 1),
	required: rpc.zod({title: z.string()}).command(async ({title}) => ({title})),
	withErrors: rpc.command(async ({ok}: {ok: boolean}) =>
		ok ? {done: true} : rpc.error.make("NOPE", "nope", {reason: "x"})),
	ctxTyped: appRpc.query(async (_: {}, ctx) => ctx.user),
};

const [client, cfg] = createClient<typeof api>("/rpc");

async function checks() {
	// Zod input type on the client: defaulted fields are optional.
	await client.withDefault.$query({});
	await client.withDefault.$query();
	await client.withDefault.$query({n: 1});
	// @ts-expect-error wrong argument type
	await client.withDefault.$query({n: "1"});

	// Endpoints without arguments can be called without args.
	await client.noArgs.$query();

	// Required args stay required.
	// @ts-expect-error missing args
	await client.required.$command();
	// @ts-expect-error missing field
	await client.required.$command({});
	client.required.$command.request({title: "x"});

	// Built-in error codes narrow to their shapes.
	const r = await client.required.$command({title: "x"});
	if (r.isError("INVALID_ARGUMENT")) {
		const issues = r.result.issues;
		expectType<Equal<typeof issues, import("../src/index.js").RpcValidationIssue[] | undefined>>();
	}
	if (r.isError("INTERNAL_ERROR")) {
		const id: string = r.result.correlationId;
	}
	if (r.isOK()) {
		const ok: {title: string} = r.result;
		// @ts-expect-error success result is not a number
		const wrong: number = r.result;
	}

	// Endpoint-declared errors keep their own shape.
	const e = await client.withErrors.$command({ok: false});
	if (e.isError("NOPE")) {
		const reason: string = e.result.reason;
	}

	expectType<Equal<RpcResult<typeof client.required>, {title: string}>>();
	expectType<Equal<RpcResult<typeof client.ctxTyped>, string>>();
}

const sm: ServerMiddleware = async (_ctx, next) => next();
const cm: ClientMiddleware = async (_ctx, next) => next();
cfg.$ = cm;
void sm;
void checks;
