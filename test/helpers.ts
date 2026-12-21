import {Packr} from "msgpackr";

const packr = new Packr({structuredClone: true, useRecords: true});

/** Encodes a value as MessagePack the same way the client does. */
export function pack(value: unknown): Uint8Array<ArrayBuffer> {
	return new Uint8Array(packr.pack(value));
}

/** Builds a raw POST request to the given RPC path. */
export function post(path: string, headers: Record<string, string>, body: BodyInit | null): Request {
	return new Request(`http://localhost/rpc/${path}`, {method: "POST", headers, body});
}

/** Silences console.error while `fn` runs and returns the captured calls. */
export async function captureErrors<T>(fn: () => Promise<T>): Promise<{result: T; calls: unknown[][]}> {
	const original = console.error;
	const calls: unknown[][] = [];
	console.error = (...args: unknown[]) => void calls.push(args);
	try {
		return {result: await fn(), calls};
	} finally {
		console.error = original;
	}
}
