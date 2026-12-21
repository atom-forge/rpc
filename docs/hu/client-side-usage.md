# Kliensoldali használat

## `createClient`

A `createClient` függvény egy új API klienst hoz létre. Annak a módja, ahogyan egy végpontot meghívsz a kliensen (`$query` vagy `$get`), meg kell hogy egyezzen azzal, ahogyan az a szerveren definiálva lett (`rpc.query` vagy `rpc.get`).

```typescript
import {createClient} from '@atom-forge/rpc';
import type {api} from './api';

const [client, cfg] = createClient<typeof api>('/rpc');

// Ha a szerver végpont rpc.query-vel lett definiálva:
const result = await client.posts.list.$query({page: 1});

// Command (parancs) hívás
await client.posts.create.$command({title: 'Hello World'});
```

## Hívási opciók (Call Options)

Minden RPC metódus (`$command`, `$query`, `$get`) elfogad egy opcionális második argumentumot hívásonkénti opciókkal:

```typescript
const result = await client.posts.list.$query({page: 1}, {
	// A kérés megszakítása egy AbortController használatával
	abortSignal: controller.signal,

	// Feltöltési/letöltési folyamat követése (belsőleg XHR-t használ)
	onProgress: ({loaded, total, percent, phase}) => {
		console.log(`${phase}: ${percent}%`);
	},

	// Egyéni kérés (request) fejlécek hozzáadása csak ehhez a híváshoz
	headers: new Headers({'X-Custom-Header': 'value'}),

	// Megszakítás 5 másodperc után; ekkor a válasz státusza 'TIMEOUT'
	timeout: 5000,
});
```

## Kliens opciók

A `createClient` egy opcionális második argumentumot is fogad:

```typescript
const [client, cfg] = createClient<typeof api>('/rpc', {
	// A fetch/XHR lecserélése: (request) => Promise<Response> függvény, vagy handle()-del rendelkező objektum
	transport: rpcHandler,
	// Az ennél hosszabb $query URL-ek POST törzsben küldik az argumentumokat (alapértelmezés: 4096)
	maxUrlLength: 4096,
});
```

**Szerveroldali renderelés (SSR).** Szerveren add át az `RpcHandler`-t (vagy egy keretrendszer-fetch-et, pl. a SvelteKit `event.fetch`-ét) `transport`-ként, így a végpontok HTTP-kör nélkül, folyamaton belül hívódnak. A kliens middleware-ek továbbra is lefutnak, ezért ha a végpontoknak kell, egy middleware-rel add tovább a bejövő kérés sütijeit vagy authorization fejlécét. Egyedi transport esetén nincs `onProgress` jelentés.

```typescript
// csak szerveroldali modul
const [serverClient, serverCfg] = createClient<typeof api>('/rpc', {transport: rpcHandler});
serverCfg.$ = makeClientMiddleware(async (ctx, next) => {
	ctx.request.headers.set('cookie', incomingCookieHeader);
	return await next();
});
```

**Hosszú lekérdezések.** A `$query` argumentumai az URL-ben utaznak. Ha az URL hosszabb lenne a `maxUrlLength`-nél, a kliens MessagePack `POST` törzsben küldi őket; a szerver mindkettőt elfogadja. Az ilyen `POST` lekérdezések válasza nem kerül HTTP-cache-be.

## Request építés

Minden RPC metóduson elérhető egy `.request(args, options?)` segédfüggvény is. Ez olyan Web API `Request` objektumot épít, amely ugyanazt az URL-t, methodot, headereket és body kódolást használja, mint a normál kliens hívás, de nem indít hálózati kérést.

Ez olyan teszteknél hasznos, ahol a valódi RPC handlert szeretnéd futtatni HTTP szerver indítása nélkül:

```typescript
const [client] = createClient<typeof api>('/rpc');
const handler = createHandler(api, '/rpc');

const request = client.posts.create.$command.request(
	{title: 'Hello'},
	{
		headers: {
			cookie: 'session=test-session',
		},
	}
);

const response = await handler.handle(request);
```

A `.request()` nem futtat kliens middleware-eket. Teszthez szükséges headereket vagy cookie-kat az `options.headers` mezőn keresztül adj át.

Ha a dekódolt `RpcResponse` kell, használd a `.response(response)` metódust:

```typescript
const rpcResponse = await client.posts.create.$command.response(response);
```

A gyakori in-process tesztesetre a `.handle(handler, args, options?)` felépíti a requestet, meghívja a handlert, és dekódolja a választ:

```typescript
const res = await client.posts.create.$command.handle(
	handler,
	{title: 'Hello'},
	{
		headers: {
			cookie: 'session=test-session',
		},
	}
);

if (res.isOK()) {
	console.log(res.result);
}
```

## `RpcResult<T>`

Egy segédtípus (utility type), amely kinyeri a sikeres visszatérési típust egy RPC metódusból. Hasznos állapot (state) változók vagy függvény visszatérési típusok típusozásához anélkül, hogy manuálisan ki kellene írni a teljes válasz (response) típust.

```typescript
import type {RpcResult} from '@atom-forge/rpc';

// Ajánlott: add át a metódus leíró objektumot
type Posts = RpcResult<typeof client.posts.list>;

// Szintén működik: add át közvetlenül a hívható függvényt
type Posts = RpcResult<typeof client.posts.list.$query>;

// Példa Svelte $state-tel
let posts = $state<RpcResult<typeof client.posts.list>>([]);
```

## `RpcResponse`

Minden RPC hívás egy `RpcResponse` objektummal tér vissza, amely a következő tagokkal rendelkezik:

| Tag | Leírás |
|---|---|
| `res.isOK()` | `true` ha a hívás sikeres volt — a `res.result`-ot a sikeres típusra szűkíti |
| `res.isError(code?)` | `true` ha hiba történt; opcionálisan ellenőriz egy specifikus kódot |
| `res.status` | `'OK'` siker esetén, vagy a hibakód stringje |
| `res.result` | `TSuccess` az `isOK()` után, egyébként a teljes unió |
| `res.ctx` | A teljes `ClientContext` ehhez a híváshoz |

**Hibakód formátum:**

- Alkalmazásszintű hibák: `'INVALID_ARGUMENT'`, `'PERMISSION_DENIED'`, egyedi kódok, stb.
- Transzport hibák: `'HTTP:401'`, `'HTTP:404'`, `'HTTP:500'`, stb.
- Hálózati hibák: `'NETWORK_ERROR'`
- Megszakított kérések (`abortSignal`): `'ABORTED'`
- Időtúllépés (`timeout`): `'TIMEOUT'`

```typescript
const res = await client.posts.create.$command({title: 'Hello'});

if (res.isOK()) {
	console.log(res.result);             // típusos eredmény
} else if (res.isError('INVALID_ARGUMENT')) {
	console.log(res.result.message);     // hiba részletei
} else if (res.isError('HTTP:401')) {
	// átirányítás a bejelentkezéshez
} else {
	console.log(res.status, res.result); // bármilyen más hiba
}

// Hozzáférés a kontextushoz (válasz fejlécek, eltelt idő, stb.)
console.log(res.ctx.response?.status);
console.log(res.ctx.elapsedTime);
```

## Fájlfeltöltések (File Uploads)

A `$command` végpontok automatikusan felismerik a `File` vagy `File[]` értékeket az argumentumokban, és átváltanak egy `multipart/form-data` kérésre. Kombinálhatod a fájlfeltöltéseket normál argumentumokkal, és követheted a folyamatot (progress).

```typescript
// Szerveroldal
const api = {
	posts: {
		create: rpc.command(async ({title, cover}: { title: string; cover: File }) => {
			// A cover egy File objektum
		}),
	},
};

// Kliensoldal
const coverFile = document.querySelector('input[type=file]').files[0];

await client.posts.create.$command(
	{title: 'Hello', cover: coverFile},
	{
		onProgress: ({percent, phase}) => console.log(`${phase}: ${percent}%`),
	}
);
```

Több fájl esetén használj egy tömböt, és tegyél `[]` utótagot a kulcshoz:

```typescript
// Szerveroldal
const api = {
	media: {
		upload: rpc.command(async ({files}: { files: File[] }) => { ...
		}),
	},
};

// Kliensoldal
await client.media.upload.$command({'files[]': selectedFiles});
```

## `clientLogger`

A `clientLogger` egy beépített kliensoldali middleware, amely naplózza az RPC hívás részleteit a böngésző konzoljába — beleértve a kérés útvonalát, az argumentumokat, a választ, az időzítést és a HTTP státuszkódot.

```typescript
import {createClient, clientLogger} from '@atom-forge/rpc';

const [client, cfg] = createClient<typeof api>('/rpc');
cfg.$ = clientLogger('/rpc'); // globális alkalmazás
```

## `makeClientMiddleware`

A `makeClientMiddleware` függvény kliensoldali middleware létrehozására szolgál.

> ⚠️ **Mindig térj vissza (`return`) az `await next()` hívással** a middleware-edben, vagy utófeldolgozás után a mentett eredménnyel. A hívó azt kapja, amit a middleware-lánc visszaad.

```typescript
import {makeClientMiddleware} from '@atom-forge/rpc';

const loggerMiddleware = makeClientMiddleware(async (ctx, next) => {
	console.log('Kérés:', ctx.path, ctx.getArgs());
	const result = await next(); // ✅ mindig térj vissza a next() eredményével
	console.log('Válasz:', ctx.result);
	return result;
});

// Middleware alkalmazása az összes útvonalra
cfg.$ = loggerMiddleware;
```

A `cfg.$`-hez, egy csoporthoz vagy egy végponthoz való értékadás **hozzáfűz** a már ott regisztrált middleware-ekhez, nem cseréli le őket. A futási sorrend kívülről befelé halad: globális, csoport, végpont, ezen belül a regisztráció sorrendjében.

A middleware a `next()` hívása nélkül is válaszolhat — például cache-ből vagy tesztben — egy saját `RpcResponse` visszaadásával:

```typescript
import {makeClientMiddleware, RpcResponse} from '@atom-forge/rpc';

cfg.posts.list = makeClientMiddleware(async (ctx, next) => {
	const cached = cache.get(ctx.getArgs());
	if (cached) return RpcResponse.ok(cached); // nincs hálózati kérés
	return await next();
});
```

A hívó azt kapja, amit a middleware-lánc visszaad. Ha egy middleware meghívja a `next()`-et, de nem tér vissza vele, a kliens a hálózati válaszra esik vissza; ha egyik sem ad `RpcResponse`-t, a hívás `TypeError`-t dob.
