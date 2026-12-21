# Javítandók

Projekt-review alapján (2026-11-05), fontossági sorrendben. A ✅ jelölésű pontok futtatással ellenőrizve.

## P0 — Kritikus (biztonság, alapfunkció nem működik)

> **Kész (2026-11-05)** — mind a négy pont javítva, Node és Bun alatt ellenőrizve; részletek a `CHANGELOG.md` `[Unreleased]` szakaszában.

1. ✔ **CSRF-védelem hiánya** ✅ — `src/server/create-handler.ts:105-110`
   A szerver üres Content-Type-ot msgpack-ként fogad el, és `multipart/form-data`-t is — mindkettő preflight nélküli „simple request”. A kliens `credentials: "include"`-dal hív, így egy idegen oldal `fetch(..., {mode: "no-cors", body: Blob})` hívással bármelyik `command`-ot lefuttathatja a felhasználó sütijeivel.
   - Az üres Content-Type ne legyen msgpack.
   - Opcionális `Origin`-ellenőrzés vagy kötelező saját fejléc (pl. `x-atom-forge-rpc`) a `createHandler` opciói között.

2. ✔ **`ServerContext` és publikus típusok nincsenek exportálva** — `src/index.ts`
   A dokumentáció (en, hu, book) `import {ServerContext} from '@atom-forge/rpc'`-t mutat, ez nem létezik; az `exports` mező miatt mélyebb útvonalról sem importálható, így a custom server context használhatatlan.
   - Exportálni: `ServerContext`, `ClientContext`, `ServerMiddleware`, `ClientMiddleware`, `CallOptions`, `ApiClientDefinition`, `CookieOptions`.
   - A `ServerContext` `@internal` jelölését eltávolítani.

3. ✔ **Body nélküli státuszok 500-at adnak Node-on** ✅ — `src/server/create-handler.ts:145-169`
   `ctx.status.noContent()` (204), valamint 205, 304 és az 1xx shortcutok esetén a `new Response(body, {status})` Node-on hibát dob → `INTERNAL_ERROR`. Bun alatt nem jön elő.
   - Ezeknél a státuszoknál `null` body; az 1xx shortcutokat eltávolítani.

4. ✔ **Hiányzó `Vary: Accept`, mindig `public` cache** — `src/server/create-handler.ts:152`
   Ugyanaz az URL JSON-t vagy msgpack-et ad vissza az `Accept` fejléctől függően, így egy CDN rossz formátumot szolgálhat ki. A `public` miatt sütis, felhasználónként eltérő válasz megosztott cache-be kerülhet.
   - `Vary: Accept` minden cache-elhető válaszra.
   - `ctx.cache.set(seconds, {private?: boolean})` vagy hasonló opció; megfontolandó a `private` alapértelmezés.

## P1 — Fontos (hibás viselkedés, hiányzó alapok)

> **Kész (2026-11-05)** — mind a hét pont javítva; tesztek: `bun run test` (Node + Bun, 31 teszt + típustesztek). Részletek a `CHANGELOG.md`-ben.

5. ✔ **Nincsenek tesztek, nincs CI** — `package.json`, `.github/workflows/`
   Nincs test script, és a publish workflow tesztelés nélkül publikál.
   - Teszt­készlet (`bun test`) a `.handle()` helperre építve; CI pull requestekre; a publish előtt tesztfuttatás.
   - Lefedendő legalább: a jelen lista hibái, a content negotiation, a multipart, a middleware-sorrend és a Zod-hibák.

6. ✔ **Request body méretkorlát hiánya** — `src/server/create-handler.ts:189-251`
   Tetszőleges méretű bemenet dekódolódik (msgpack `structuredClone`, JSON, multipart) — DoS-felület.
   - `maxBodySize` opció a `createHandler`-ben, túllépésnél 413.

7. ✔ **Kezeletlen hiba válasza** ✅ — `src/server/create-handler.ts:128-139`
   - Mindig JSON-t küld, az `Accept` fejléctől függetlenül; a kliens először msgpack-ként próbálja dekódolni, és csak véletlenül jut el a JSON fallbackig. → a `makeResponse`-on keresztül, negotiation szerint válaszoljon.
   - A generált `correlationId` nem kerül a szerver logjába, így semmire nem jó. → logolni a hibával együtt.
   - Elvesznek a middleware által beállított fejlécek és sütik.

8. ✔ **Kliens: a pipeline visszatérési értéke figyelmen kívül marad** ✅ — `src/client/create-client.ts:89-97`
   A kliens a `ctx.result`-ot olvassa, nem a pipeline visszatérési értékét; egy `next()` nélkül visszatérő middleware (cache, mock) `_attachCtx of undefined` hibát okoz. A dokumentáció „return await next()” figyelmeztetése a kliensre félrevezető.
   - A pipeline visszatérési értékét használni, a `ctx.result`-ot abból beállítani; érthető hiba, ha nem `RpcResponse` jön vissza.

9. ✔ **Hibás kliens-típusok** ✅ — `src/client/types.ts`
   - A Zod argumentumtípusnál az output típus kerül a kliensre az input helyett (`z.input`): `z.number().default(5)` esetén a mező kötelező.
   - Argumentum nélküli végpont nem hívható `$query()`-ként.
   - `isError('INVALID_ARGUMENT')` után a `res.result.issues` típushiba (`never`). A beépített kódokat (`INVALID_ARGUMENT` Zod esetén, `INTERNAL_ERROR`, `HTTP:${number}`, `NETWORK_ERROR`) a hibaunióba kell venni.

10. ✔ **Laza `match()` prefix** ✅ — `src/server/create-handler.ts:71`
    A `/rpc` prefix a `/rpcx/...` és a `/rpc-admin/...` útvonalakat is elkapja.
    - Egyezés csak `pathname === prefix` vagy `startsWith(prefix + "/")` esetén.

11. ✔ **Hibás dokumentációs példák** — `docs/en`, `docs/hu`, `book/`
    - `rpc.zod({id: z.number()}).get(...)` mindig `INVALID_ARGUMENT`-et ad ✅, mert a `get` argumentumai stringek → `z.coerce.number()`.
    - Next.js adapter: `({ request }) => ...` helyett `(request: Request) => ...`.
    - Express adapter: a `body: req` (Node stream) `duplex: 'half'` és `Readable.toWeb` nélkül nem működik; a tömb értékű fejléceket sem kezeli jól.

## P2 — Közepes

> **Kész (2026-11-05)** — mind a hét pont javítva; tesztek: `test/p2.test.ts`. Részletek a `CHANGELOG.md`-ben.

12. ✔ **`buildRequest` módosítja a `ctx.args`-ot** — `src/client/create-client.ts:167-177`
    Kitörli belőle a fájlokat: egy retry-middleware második `next()` hívásánál a fájlok hiányoznak, és a `ctx.getArgs()` sem adja vissza őket. → másolaton dolgozzon.

13. ✔ **Multipart feldolgozási hiba 500-at ad 400 helyett** — `src/server/create-handler.ts:213`
    A `request.formData()` kivétele nem `ParseError`. → becsomagolni. *(Kész a P1 body-limit javításával együtt.)*

14. ✔ **Minden `ZodError` `INVALID_ARGUMENT`-ként jön vissza** — `src/server/create-handler.ts:129`
    Akkor is, ha az implementáció belsejéből jön (saját adat validálása), ami belső részleteket szivárogtat ki. → csak az argumentum-validáció hibáját fordítani `INVALID_ARGUMENT`-re.

15. ✔ **Az abort `NETWORK_ERROR`-ként jön vissza** — `src/client/create-client.ts:150-152`
    Nem különböztethető meg a valódi hálózati hibától. → külön kód, pl. `ABORTED`.

16. ✔ **Az XHR-ág nem állítja be a `withCredentials`-t** — `src/client/create-client.ts:379`
    Cross-origin `onProgress` mellett nem mennek a sütik, a fetch-ággal ellentétben.

17. ✔ **CORS / OPTIONS kezelés hiánya** — `src/server/create-handler.ts:75`
    A preflight 405-öt kap, így más originről a msgpack command nem használható. → opcionális CORS konfiguráció.

18. ✔ **`$get` argumentum-kódolás** — `src/client/create-client.ts:195-202`, `src/server/create-handler.ts:171-175`
    Objektumból `"[object Object]"` lesz, és az ismétlődő query kulcsok elvesznek. → tömbök támogatása, nem skalár érték esetén hiba vagy figyelmeztetés.

19. ✔ **Kulcsütközés figyelmeztetés nélkül** — `src/server/create-handler.ts:24`
    A `getUserID` és a `getUserId` ugyanarra a `get-user-id`-re képződik le, és az egyik felülírja a másikat. → hibát dobni a `createHandler`-ben.

## P3 — Alacsony / funkcióbővítés

> **Részben kész (2026-11-05)** — 20–23 kész (tesztek: `test/p3.test.ts`); a 24. pontból két tétel nyitott, lásd ott.

20. ✔ **SSR: injektálható `fetch` / in-process transport** — `src/client/create-client.ts:287-295`
    A szerveroldalon a relatív `baseUrl` a `http://localhost`-ra esik vissza. Tervben: `notes/ssr.md`.

21. ✔ **Request timeout opció** a `CallOptions`-ben; hosszú `$query` argumentumnál fallback POST-ra (414 URI Too Long).

22. ✔ **Szemantikai inkonzisztenciák dokumentálása vagy egységesítése**
    - Az `rpc.error.internalError()` 200-zal tér vissza, a kezeletlen hiba 500-zal, ugyanazzal a kóddal.
    - A `cfg.$ = mw` ismételt használata hozzáfűz, nem cserél.

23. ✔ **Kódhigiénia**
    - Magyar kommentek és emojik: `src/client/create-client.ts:311,317`, `src/client/types.ts:123,128`.
    - Hibás JSDoc: a `ClientContext` `abortSignal` és `onProgress` mezőjének leírása „cache duration”.
    - `errors.ts`: a `details` felülírhatja a hibakulcsot (a spread sorrendjét megfordítani).
    - `package.json` `exports`: a `types` feltétel kerüljön az első helyre.

24. **Repo-rendetlenség**
    - ✔ Az `.idea/` mappa verziókövetésben van (benne egy `tango.iml` maradvánnyal) → `.gitignore`.
    - ✔ A `CHANGELOG` 0.3.18-as bejegyzése magyar nyelvű → lefordítva angolra.
    - ✔ A `docs/en`, a `docs/hu` és a `book/` párhuzamosan tartja karban ugyanazt a tartalmat → döntés: a `book/` az egyetlen forrás, ebből készül a `docs/en/` (mérettől függően egy oldal vagy a könyv fejezeteit követő fájlok), abból pedig a magyar `docs/hu/` ugyanilyen szerkezetben (`AGENTS.md`, „Documentation”).
    - **Nyitott (20. pont folytatása):** a globális `configureSsrHandler` / `withSsrTransport` API (`notes/ssr.md`) még csak javaslat.

## Keretrendszer (2026-11-05)

- **Release: váltás az `@atom-forge/ship`-re.** A `scripts/pub.ts`, `pub-check.ts` és `changelog-release.ts` helyett `ship-it`: devDependency, `package.json` `ship.verify` a csomag ellenőrző parancsaival, `pub` / `pub-check` scriptek, a publish workflow-ban `ship-it validate` (a `ship-it init` beállítja). Megoldja a tiszta munkakönyvtár ellenőrzését és az atomikus pusht is. Utána az `AGENTS/devrules.md` release-sorát frissíteni. Minta: date-format.
- **`README-AI.md` az `AGENTS/documentation.md` szerint:** egyfájlos tömör referencia — alapszabályok, publikus API szignatúrákkal, minimális teljes példa, gyakori bővítések, buktatók, dokumentációs térkép, és hogy ütközésnél a `docs/en` a mérvadó.
