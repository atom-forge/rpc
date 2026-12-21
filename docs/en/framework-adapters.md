## Framework Adapters

`createHandler` works on standard `Request` → `Response`. Each framework needs ~2–5 lines of adapter code.

### SvelteKit

```typescript
// src/routes/rpc/[...path]/+server.ts
import {createHandler} from '@atom-forge/rpc';
import {api} from '$lib/api';

const rpc = createHandler(api, '/rpc');
export const GET = ({request}) => rpc.handle(request);
export const POST = GET;
```

**Alternative: `hooks.server.ts`**

Instead of a route file, you can intercept RPC requests directly in the server hook — useful if you already have a `hooks.server.ts` or prefer to keep all server logic in one place:

```typescript
// src/hooks.server.ts
import { createHandler } from '@atom-forge/rpc';
import { api } from '$lib/api';

const rpc = createHandler(api, '/rpc');

export const handle = async ({ event, resolve }) => {
  if (rpc.match(event.request)) return rpc.handle(event.request);
  return resolve(event);
};
```

No route file needed. The hook runs before SvelteKit's router, so it's marginally faster and doesn't require a `src/routes/rpc/` directory.

### Express

```typescript
import { Readable } from 'node:stream';
import { createHandler } from '@atom-forge/rpc';
import { api } from './api';

const rpc = createHandler(api, '/rpc');

// Mount before body parsers (express.json() etc.): the handler reads the raw body stream.
app.use(async (req, res, next) => {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else if (value !== undefined) headers.set(key, value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const request = new Request(`${req.protocol}://${req.get('host')}${req.originalUrl}`, {
    method: req.method,
    headers,
    body: hasBody ? (Readable.toWeb(req) as ReadableStream) : undefined,
    duplex: 'half', // required by Node.js for streaming request bodies
  } as RequestInit);
  if (!rpc.match(request)) return next();
  const response = await rpc.handle(request);
  res.status(response.status);
  // append (not setHeader) so multiple Set-Cookie headers survive
  response.headers.forEach((v, k) => res.append(k, v));
  res.end(Buffer.from(await response.arrayBuffer()));
});
```

### Hono

```typescript
import { createHandler } from '@atom-forge/rpc';
import { api } from './api';

const rpc = createHandler(api, '/rpc');
app.all('/rpc/*', (c) => rpc.handle(c.req.raw));
```

### Next.js (App Router)

```typescript
// app/rpc/[...path]/route.ts
import { createHandler } from '@atom-forge/rpc';
import { api } from '@/lib/api';

const rpc = createHandler(api, '/rpc');
// Route handlers receive the Web API Request itself
export const GET = (request: Request) => rpc.handle(request);
export const POST = GET;
```

### Nuxt 3

```typescript
// server/routes/rpc/[...path].ts
import { createHandler } from '@atom-forge/rpc';
import { toWebRequest } from 'h3';
import { api } from '~/lib/api';

const rpc = createHandler(api, '/rpc');
export default defineEventHandler((event) => rpc.handle(toWebRequest(event)));
```

> `toWebRequest()` converts the h3 event into a standard `Request`. `defineEventHandler` natively accepts a `Response` return value.

### CORS

When `createHandler` is configured with `cors` (see [Server-side usage](server-side-usage.md)), also route `OPTIONS` requests to the handler — for example `export const OPTIONS = GET;` in SvelteKit and Next.js route files. Hook-based and catch-all adapters (`hooks.server.ts`, Express, Hono's `app.all`, Nuxt) already pass every method through.
