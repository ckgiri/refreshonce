# refreshonce

[![npm version](https://img.shields.io/npm/v/refreshonce)](https://www.npmjs.com/package/refreshonce)
[![license](https://img.shields.io/npm/l/refreshonce)](LICENSE)

A page loads and sends five requests. The access token expired a minute ago, so all five come back as 401. Five refresh calls go out. The server accepts the first refresh token, sees it used again four times, and logs the user out.

refreshonce wraps `fetch` so that one refresh happens and all five requests are sent again. This also holds when the same app is open in several tabs.

No dependencies. TypeScript types included.

```bash
npm install refreshonce
```

```js
import { refreshOnce } from 'refreshonce';

const api = refreshOnce({
  origins: ['https://api.example.com'],
  getToken: () => localStorage.getItem('token'),
  refresh: async ({ signal }) => {
    const res = await fetch('https://api.example.com/refresh', {
      method: 'POST',
      credentials: 'include',
      signal,
    });
    if (res.status === 401) return false; // the user must log in again
    if (!res.ok) throw new Error('Refresh failed');
    localStorage.setItem('token', (await res.json()).token);
  },
  onLogout: () => location.assign('/login'),
});

const res = await api('https://api.example.com/orders'); // same as fetch
```

Inside `refresh`, use plain `fetch`. Calling `api` there would wait for itself until the timeout.

## What `refresh` should do

| Result | What happens |
|---|---|
| Finishes normally | Waiting requests are sent again with the new token |
| Returns `false` | `onLogout` runs once and the requests return their 401 |
| Throws an error | The requests fail with that error. The user stays logged in, and the next request tries again |

The third case matters on a weak connection: losing signal should not log anyone out.

## Cookie logins

If the browser holds the login in an HttpOnly cookie, leave out `getToken`:

```js
const api = refreshOnce({
  refresh: async () => {
    const res = await fetch('/refresh', { method: 'POST' });
    if (res.status === 401) return false;
    if (!res.ok) throw new Error('Refresh failed');
  },
});
```

## With other clients

Any client that accepts a custom `fetch` works:

```js
ky.create({ fetch: api });
createClient({ baseUrl, fetch: api }); // openapi-fetch
```

## Options

| Option | Default | Meaning |
|---|---|---|
| `refresh` | required | Renews the login and stores the result |
| `getToken` | none | Returns the current access token |
| `origins` | the page's origin | Where the token may be sent. Other addresses get a plain `fetch` |
| `isExpired` | status 401 | Decides whether a response means the login expired |
| `authorize` | `Authorization: Bearer` | Adds the token to the headers |
| `onLogout` | none | Runs when `refresh` returns `false` |
| `timeout` | `15000` | Longest time for a refresh, in milliseconds |
| `name` | `refreshonce` | Shared by tabs. Set it if two apps run on one origin |
| `fetch` | global `fetch` | The fetch function to use |

If `isExpired` reads the body, read a copy: `(await res.clone().json()).code === 'expired'`.

## Good to know

- Each request is retried once. If the second answer is also 401, you get that response.
- A request that already has an `Authorization` header is left alone.
- A `ReadableStream` body can't be sent twice. The login is renewed, but you get the 401 and must send it again.
- Tabs take turns using the browser's Web Locks API, which needs HTTPS or localhost. Without it, each tab still refreshes only once.
- If tokens are kept in memory, tabs can't share them. Each tab refreshes for itself, one after another.
- On a server, create one `api` per user. Never share it between users.

## Tests

The two-tab tests pass in Edge, Chrome, Firefox and WebKit, the engine Safari uses. Their server accepts each refresh token once, as in the example at the top.

`npm test` uses an installed copy of Edge. Set `BROWSER` to `chrome`, `firefox` or `webkit` for the others. Firefox and WebKit need `npx playwright-core install firefox webkit` first.

## Contributing

Report problems in [issues](https://github.com/ckgiri/refreshonce/issues). Include your `refresh` function with secrets removed.

## License

[MIT](LICENSE)
