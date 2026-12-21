# Communication Protocol

Rpc uses **MessagePack** as its primary communication protocol for efficiency and performance. For clients that do not support MessagePack, it can fall back to **JSON**.

- **`$command`**: Sends data in the request body, encoded with MessagePack (`application/msgpack`). Plain JSON (`application/json`) is also accepted by the server. File uploads use `multipart/form-data` and must carry the `x-atom-forge-rpc` header (CSRF protection; the client adds it automatically). Any other or missing `Content-Type` is rejected with `415`.
- **`$query`**: Sends data in the URL's query string, encoded with MessagePack and Base64. This is the recommended method for cacheable queries. Arguments that would make the URL longer than the client's `maxUrlLength` (default 4096) are sent as a MessagePack `POST` body instead; those responses are not HTTP-cached.
- **`$get`**: Sends data as plain text in the URL's query string. Useful for clients that do not support MessagePack, or for simple non-complex queries. Arrays are sent as repeated `key[]` parameters and arrive as string arrays (repeated plain keys also become arrays); `Date` values are sent as ISO strings; objects are rejected — use `$query` for structured data.

The server automatically detects the client's `Accept` header and responds with either MessagePack or JSON.

## Response Headers

Every response includes the following headers:

| Header                       | Description                                 |
|------------------------------|---------------------------------------------|
| `x-atom-forge-rpc-exec-time` | Server-side execution time in milliseconds. |
| `Vary: Accept`               | The response format depends on the `Accept` header. |

GET responses whose endpoint called `ctx.cache.set()` also include `Cache-Control: private, max-age=…` (or `public` when requested).
