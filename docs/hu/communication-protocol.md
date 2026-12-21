# Kommunikációs protokoll

Az Rpc elsődleges kommunikációs protokollként a **MessagePack**-et használja a hatékonyság és a teljesítmény érdekében. Olyan kliensek esetében, amelyek nem támogatják a MessagePack-et, visszatérhet a **JSON** használatához.

- **`$command`**: A kérés törzsében (body) küldi el az adatokat MessagePack-kel kódolva (`application/msgpack`). A szerver az egyszerű JSON-t (`application/json`) is elfogadja. A fájlfeltöltés `multipart/form-data` formátumú, és tartalmaznia kell az `x-atom-forge-rpc` fejlécet (CSRF-védelem; a kliens automatikusan hozzáadja). Minden más vagy hiányzó `Content-Type` esetén a válasz `415`.
- **`$query`**: Az URL query stringjében küldi el az adatokat MessagePack-kel és Base64-gyel kódolva. Ez az ajánlott módszer a gyorsítótárazható (cacheable) lekérdezésekhez. Ha az argumentumoktól az URL hosszabb lenne a kliens `maxUrlLength` értékénél (alapértelmezés: 4096), MessagePack `POST` törzsben mennek; ezek a válaszok nem kerülnek HTTP-cache-be.
- **`$get`**: Egyszerű szövegként küldi el az adatokat az URL query stringjében. Hasznos olyan kliensek számára, amelyek nem támogatják a MessagePack-et, vagy egyszerűbb lekérdezésekhez. A tömbök ismételt `key[]` paraméterként mennek, és string-tömbként érkeznek (az ismételt sima kulcsok is tömbbé válnak); a `Date` ISO stringként megy; objektumot a kliens nem fogad el — strukturált adathoz használd a `$query`-t.

A szerver automatikusan észleli a kliens `Accept` fejlécét, és MessagePack vagy JSON formátumban válaszol.

## Válasz fejlécek (Response Headers)

Minden válasz tartalmazza az alábbi fejléceket:

| Fejléc | Leírás |
|---|---|
| `x-atom-forge-rpc-exec-time` | Szerveroldali végrehajtási idő ezredmásodpercben (ms). |
| `Vary: Accept` | A válasz formátuma az `Accept` fejléctől függ. |

Azok a GET válaszok, amelyek végpontja meghívta a `ctx.cache.set()`-et, `Cache-Control: private, max-age=…` (kérésre `public`) fejlécet is kapnak.
