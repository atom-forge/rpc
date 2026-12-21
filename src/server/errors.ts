import {RPC_ERROR_KEY} from "../util/constants.js";

export function invalidArgument(details?: Record<string, any>) {
	return {...details, [RPC_ERROR_KEY]: "INVALID_ARGUMENT" as const};
}

export function permissionDenied(details?: Record<string, any>) {
	return {...details, [RPC_ERROR_KEY]: "PERMISSION_DENIED" as const};
}

export function internalError(details?: Record<string, any>) {
	return {
		correlationId: crypto.randomUUID(),
		...details,
		[RPC_ERROR_KEY]: "INTERNAL_ERROR" as const,
	};
}
