export const RPC_ERROR_KEY = "atomforge.rpc.error" as const;

/**
 * Request header the client adds to multipart (file upload) commands.
 * Browsers cannot attach custom headers to cross-site requests without a CORS preflight,
 * so requiring it blocks CSRF via cross-site form posts.
 */
export const RPC_REQUEST_HEADER = "x-atom-forge-rpc" as const;
