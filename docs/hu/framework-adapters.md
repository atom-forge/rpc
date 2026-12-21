# Keretrendszer adapterek

A `createHandler` a szabványos `Request` → `Response` felületen működik. Minden keretrendszerhez nagyjából 2–5 soros adapterkódra van szükség.

### SvelteKit

```typescript
// src/routes/rpc/[...path]/+server.ts
import {createHandler} from '@atom-forge/rpc';
import {api} from '$lib/api';

const rpc = createHandler(api, '/rpc');
export const GET = ({request}) => rpc.handle(request);
export const POST = GET;
```

**Alternatíva: `hooks.server.ts`**

Egy route fájl helyett közvetlenül a server hookban is elfoghatod az RPC kéréseket — ez hasznos, ha már van egy `hooks.server.ts` fájlod, vagy jobban szereted egy helyen tartani az összes szerver logikát:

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

Nincs szükség route fájlra. A hook a SvelteKit routere előtt fut le, így valamivel gyorsabb, és nem igényel egy `src/routes/rpc/` könyvtárat.

### Express

```typescript
import { Readable } from 'node:stream';
import { createHandler } from '@atom-forge/rpc';
import { api } from './api';

const rpc = createHandler(api, '/rpc');

// A body parserek (express.json() stb.) elé kell mountolni: a handler a nyers törzs-streamet olvassa.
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
    duplex: 'half', // Node.js-ben kötelező streamelt kéréstörzshöz
  } as RequestInit);
  if (!rpc.match(request)) return next();
  const response = await rpc.handle(request);
  res.status(response.status);
  // append (nem setHeader), hogy a több Set-Cookie fejléc is megmaradjon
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
// A route handler magát a Web API Requestet kapja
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

> A `toWebRequest()` átalakítja az h3 eventet egy szabványos `Request` objektummá. A `defineEventHandler` natívan elfogad egy `Response` visszatérési értéket.

### CORS

Ha a `createHandler` `cors` opcióval van konfigurálva (lásd [Szerveroldali használat](server-side-usage.md)), az `OPTIONS` kéréseket is a handlerhez kell irányítani — például `export const OPTIONS = GET;` a SvelteKit és Next.js route fájlokban. A hook-alapú és minden metódust továbbító adapterek (`hooks.server.ts`, Express, Hono `app.all`, Nuxt) ezt már megteszik.
