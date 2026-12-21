# Frissítés (Upgrading)

Ez a fejezet verziónként, a legújabbal kezdve sorolja fel azokat a változásokat, amelyek frissítéskor teendővel járnak. Minden változásnál leírjuk, mi más, és mit kell tenned. A teendő nélküli változások csak a changelogban szerepelnek.

## 0.3.19-ről 0.4.0-ra

A 0.4.0 megerősíti a handlert (CSRF-védelem, cache fejlécek, törzsméret-korlátok), javítja a válaszkezelést, és pontosítja a kliens típusait. A legtöbb alkalmazásnak, amely mindkét oldalon az Rpc klienst használja, csak a gyorsítótárazást, a törzsméret-korlátokat és a `ZodError`-t dobó végpontokat kell átnéznie. Az egyedi (nem Rpc) klienseknél és a handler előtt álló infrastruktúránál több figyelem kell: lásd lent a kérés- és hibaformátum változásait.

> ⚠️ **Frissítési ellenőrzőlista:** nézd át az összes végpontot, amely `ctx.cache.set()`-et hív, minden commandot, amely nagy törzset vagy fájlt fogad, az API minden nem Rpc kliensét, és minden helyet, amely `NETWORK_ERROR`-t vizsgál vagy `$get` tömböket olvas.

### A gyorsítótárazás alapból privát

A `ctx.cache.set(seconds)` `Cache-Control: public, max-age=…` fejlécet küldött, így megosztott cache-ek (CDN-ek, proxyk) személyre szabott válaszokat is tárolhattak. Most `private`-ot küld, amely csak a hívó böngészőjének engedi a tárolást. A megosztott gyorsítótárazást külön kell kérni.

| | 0.3.19 | 0.4.0 |
|---|---|---|
| `ctx.cache.set(60)` | `public, max-age=60` | `private, max-age=60` |
| `ctx.cache.set(60, {public: true})` | — | `public, max-age=60` |

Minden válasz `Vary: Accept` fejlécet is kap, mert ugyanaz az URL az `Accept` fejléctől függően MessagePack-et vagy JSON-t ad vissza.

**Teendő:** azoknál a válaszoknál, amelyek minden hívó számára azonosak, és CDN-nek kell gyorsítótáraznia őket, hívd a `ctx.cache.set(seconds, {public: true})`-t. A többit hagyd, ahogy van.

### A commandokhoz pontos Content-Type kell

A handler részsztringként illesztette a `Content-Type` fejlécet, a hiányzó fejlécet pedig MessagePack-nek vette. Mindkettő lehetővé tette a CORS preflight nélküli, más oldalról érkező kéréseket. A media type-nak most pontosan `application/json`, `application/msgpack` vagy `multipart/form-data` értékűnek kell lennie (paraméter, pl. `charset` megengedett).

| Kérés `Content-Type` | 0.3.19 | 0.4.0 |
|---|---|---|
| (hiányzik) | MessagePack-ként dekódolva | `415` |
| `text/plain; x=application/json` | JSON-ként dekódolva | `415` |
| `application/json; charset=utf-8` | JSON-ként dekódolva | JSON-ként dekódolva |

**Teendő:** semmi, ha csak az Rpc klienst használod. Az egyedi klienseknek pontos `Content-Type`-ot kell küldeniük a command- és a hosszú lekérdezés-törzsekhez.

### A multipart commandokhoz kell az `x-atom-forge-rpc` fejléc

Multipart törzs preflight nélkül is küldhető más oldalról, ezért a multipart commandoknak most tartalmazniuk kell az `x-atom-forge-rpc` fejlécet; különben a handler `403 Missing x-atom-forge-rpc header` választ ad. Az Rpc kliens a feltöltésekhez automatikusan hozzáadja a fejlécet.

**Teendő:** semmi, ha az Rpc klienssel töltesz fel. Az egyedi klienseknek `x-atom-forge-rpc: 1` fejlécet kell küldeniük a multipart kérésekhez. Ha sima HTML űrlapoknak vagy más, fejlécet beállítani nem tudó klienseknek kell multipart adatot küldeniük, kapcsold ki az ellenőrzést a `createHandler(api, '/rpc', {csrfProtection: false})` hívással, és gondoskodj más CSRF-védelemről.

### A kéréstörzsek mérete korlátozott

A kéréstörzseknek nem volt méretkorlátja. A handler most a nagyobb törzseket `413`-mal utasítja el, mielőtt a végpont lefutna, akkor is, ha a `Content-Length` hiányzik.

| Törzs | Alapértelmezett korlát | Opció |
|---|---|---|
| JSON / MessagePack command, hosszú `$query` | 1 MiB | `maxBodySize` |
| Multipart feltöltés | 100 MiB | `maxUploadSize` |

A kliensen a hívás státusza `HTTP:413`.

**Teendő:** ha a végpontok nagyobb törzset vagy fájlt fogadnak, emeld meg a korlátokat:

```typescript
const rpcHandler = createHandler(api, '/rpc', {
	maxBodySize: 10 * 1024 * 1024,
	maxUploadSize: 1024 * 1024 * 1024,
});
```

Ellenőrizd a handler előtt álló proxyk törzsméret-korlátját is.

### A végpont által dobott `ZodError` belső hiba

A hívás kezelése közben dobott bármely `ZodError` `INVALID_ARGUMENT` lett az `issues` mezővel, a végponton belüli saját `.parse()` hívásaid hibái is, amelyek így belső adatszerkezeteket szivárogtattak ki a kliensnek. Most csak a végpont `rpc.zod()` sémájának validálása ad `INVALID_ARGUMENT`-et; a saját kódodból származó `ZodError` kezeletlen hiba (`INTERNAL_ERROR`, HTTP `500`, az `onError`-nak jelentve).

**Teendő:** ha egy végpont maga validál bemenetet, és a dobott `ZodError`-ra támaszkodik az `INVALID_ARGUMENT` válaszhoz, tedd át ezt a validálást az `rpc.zod()` sémába, vagy kapd el a hibát, és adj vissza alkalmazásszintű hibát:

```typescript
const parsed = schema.safeParse(input);
if (!parsed.success) return rpc.error.invalidArgument({issues: parsed.error.issues});
```

### A kezeletlen hibák a kért formátumot használják

A kezeletlen hibára mindig JSON törzzsel érkezett a válasz. Most minden más válaszhoz hasonlóan kódolódik: MessagePack, hacsak a kérés nem küld `Accept: application/json` fejlécet. A státusz (`500`), a hibakód (`INTERNAL_ERROR`) és a `correlationId` nem változott, és a hiba előtt beállított fejlécek és sütik megmaradnak. A szerver naplósora most tartalmazza a `correlationId`-t: `[rpc] Unhandled error in RPC handler (correlationId: …):`.

**Teendő:** semmi, ha az Rpc klienst használod. Az egyedi klienseknek, amelyek a hibatörzset JSON-ként értelmezik, `Accept: application/json` fejlécet kell küldeniük. Frissítsd azokat a naplószűrőket vagy riasztásokat, amelyek a régi naplóüzenetre illeszkednek.

### `$get` tömbök és objektumok

A `$get` minden értéket `String(value)`-vel szöveggé alakított: a tömbből `"a,b"`, az objektumból `"[object Object]"` lett. A szerveren az ismétlődő query kulcsnak csak egy értéke maradt meg.

| `$get` argumentum | 0.3.19 (a szerver ezt kapja) | 0.4.0 (a szerver ezt kapja) |
|---|---|---|
| `{tags: ['a', 'b']}` | `{tags: 'a,b'}` | `{tags: ['a', 'b']}` |
| `{tags: ['a']}` | `{tags: 'a'}` | `{tags: ['a']}` |
| `{when: new Date(…)}` | `{when: 'Mon Jan 05 2026 …'}` | `{when: '2026-01-05T…Z'}` |
| `{filter: {a: 1}}` | `{filter: '[object Object]'}` | a kliens `TypeError`-t dob |
| `?tag=a&tag=b` (nyers URL) | egy érték | `{tag: ['a', 'b']}` |

A tömbök ismételt `key[]` paraméterként mennek.

**Teendő:** frissítsd azokat a `get` végpontokat és sémáikat, amelyek vesszővel összefűzött stringeket bontanak fel: ezek most string-tömböt kapnak (használd pl. a `z.array(z.coerce.number())`-t). Strukturált argumentumokat `$get` helyett `$query`-vel küldj. Frissítsd a `$get` URL-eket kézzel összeállító egyedi klienseket, ha tömböt küldenek.

### A megszakított hívások `ABORTED`-ot jeleznek

Az `abortSignal`-lal megszakított hívás `NETWORK_ERROR`-t adott vissza. Most `ABORTED`-ot ad, akkor is, ha a megszakítás a válasz törzsének olvasása közben történik. Az új `timeout` hívási opció `TIMEOUT`-ot jelez.

**Teendő:** ha a kódod a `res.isError('NETWORK_ERROR')` hívással ismeri fel a megszakítást, vizsgáld helyette a `res.isError('ABORTED')`-ot. A valódi kapcsolódási hibákra továbbra is kezeld a `NETWORK_ERROR`-t.

### A hosszú `$query` hívások POST-ként mennek

A `$query` argumentumai mindig az URL-ben utaztak, ami nagy argumentumoknál `414`-gyel vagy proxyhibával végződött. Ha az URL hosszabb lenne a `maxUrlLength`-nél (új `createClient` opció, alapértelmezés 4096 karakter), a kliens most MessagePack `POST` törzsben küldi az argumentumokat, és a handler a lekérdezés-végpontoknál is elfogadja a `POST`-ot. Az ilyen válaszok nem kerülnek HTTP-cache-be.

**Teendő:** ha egy proxy, tűzfal vagy szerveroldali middleware a lekérdezés-végpontoknál csak `GET`-et enged, engedd a `POST`-ot is, vagy emeld meg a `maxUrlLength`-et, ha az infrastruktúrád elfogad hosszabb URL-eket. Ne támaszkodj HTTP-gyorsítótárazásra a nagy argumentumú lekérdezéseknél.

### A handler prefixe teljes útvonalszegmensekre illeszkedik

A `match()` a `pathname.startsWith(prefix)` feltételt vizsgálta, így a `/rpc`-re mountolt handler a `/rpcx/…` és a `/rpc-admin/…` útvonalakat is magáénak tekintette. Most csak a `/rpc` és a `/rpc/…` útvonalakra illeszkedik, a `handle()` pedig `404`-et ad a prefixen kívüli útvonalakra.

**Teendő:** szokásos beállításnál semmi. Ha a laza illesztésre építettél, mountolj külön handlereket, vagy változtasd meg a prefixet.

### Az ismétlődő végpont-útvonalak induláskor hibát dobnak

A végpontnevekből kebab-case útvonalak képződnek. Ha két név ugyanazt az útvonalat adta (például a `getUserID` és a `getUserId` is `get-user-id` lesz), az egyik végpont csendben felülírta a másikat. A `createHandler` most hibát dob: `[rpc] Duplicate RPC path "get-user-id": …`.

**Teendő:** ha az alkalmazásod ezzel a hibával nem indul el, nevezd át az egyik végpontot.

### A státuszkódok validálva vannak

A `ctx.status.continue()`, `switchingProtocols()` és `processing()` rövidítések megszűntek: `1xx` státusz nem adható vissza RPC-válaszként. A `ctx.status.set()` most `RangeError`-t dob a 200–599-en kívüli kódokra ahelyett, hogy később a `Response` konstruktorban bukna el; a hívás `INTERNAL_ERROR`-ral zárul.

**Teendő:** töröld a megszűnt rövidítések hívásait és minden 200–599-en kívüli kóddal végzett `ctx.status.set()` hívást.

### A 204, 205 és 304 válaszoknak nincs törzse

A `ctx.status.noContent()` (vagy `205` / `304`) mellett a végpont visszatérési értéke továbbra is törzsként ment ki: a Node.js elutasította a választ (`INTERNAL_ERROR`), a Bun viszont kézbesítette a törzset. A válasz most törzs nélkül megy ki, és a kliens eredménye `null`.

**Teendő:** ne adj vissza adatot a `204`-et, `205`-öt vagy `304`-et beállító végpontokból. Használj `200`-at, ha a hívónak szüksége van az eredményre.

### Megváltoztak a kliens argumentum- és hibatípusai

A kliens típusai pontosabban követik a futásidejű viselkedést, ami új típushibákat hozhat felszínre, vagy feleslegessé tehet régi castokat:

- Az argumentumtípusok a Zod séma **bemeneti** típusából származnak a kimeneti helyett. A `.default()`-tal rendelkező mezők a kliensen opcionálisak, a `z.coerce.number()` mezők számot fogadnak.
- Az `args` elhagyható, ha a végpontnak nincs kötelező argumentuma: `client.posts.list.$query()`.
- A `res.isError(code)` a beépített kódokat akkor is szűkíti, ha a végpont nem deklarálja őket: az `INVALID_ARGUMENT` az `issues`, az `INTERNAL_ERROR` a `correlationId`, a `NETWORK_ERROR`, `ABORTED` és `TIMEOUT` a `message` mezőt teszi elérhetővé.

**Teendő:** frissítés után futtasd a típusellenőrzőt. Töröld a régi típusokat megkerülő castokat, és igazítsd azt a kódot, amely a séma kimeneti típusát (például egy transzformált értéket) adta át hívási argumentumként.
