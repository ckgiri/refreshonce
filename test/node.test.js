import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { refreshOnce } from '../index.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** An API that accepts only the token in `api.valid`. */
async function start(t, options = {}) {
  const api = { valid: 'new', token: 'old', refreshes: 0, seen: [], logouts: 0 };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    api.seen.push([req.method, req.url, req.headers.authorization, body]);
    const { delay } = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
    if (delay) await wait(Number(delay));
    res.writeHead(req.headers.authorization === `Bearer ${api.valid}` ? 200 : 401);
    res.end(body || 'ok');
  });
  await new Promise((r) => server.listen(0, r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  api.url = `http://localhost:${server.address().port}`;
  api.fetch = refreshOnce({
    origins: [api.url],
    getToken: () => api.token,
    refresh: async () => { api.refreshes++; await wait(30); api.token = 'new'; },
    onLogout: () => { api.logouts++; },
    ...(typeof options === 'function' ? options(api) : options),
  });
  return api;
}
const statuses = (list) => Promise.all(list).then((all) => all.map((r) => r.status));

test('five expired requests cause one refresh and all succeed', async (t) => {
  const api = await start(t);
  assert.deepEqual(await statuses([1, 2, 3, 4, 5].map((i) => api.fetch(`${api.url}/${i}`))), [200, 200, 200, 200, 200]);
  assert.equal(api.refreshes, 1);
});

test('a slow 401 that arrives after the refresh does not start another', async (t) => {
  const api = await start(t);
  assert.deepEqual(await statuses([api.fetch(api.url), api.fetch(`${api.url}/?delay=150`)]), [200, 200]);
  assert.equal(api.refreshes, 1);
});

test('requests made during a refresh wait for the new token', async (t) => {
  const api = await start(t);
  const first = api.fetch(api.url);
  while (!api.refreshes) await wait(1);
  assert.equal((await api.fetch(`${api.url}/later`)).status, 200);
  await first;
  assert.deepEqual(api.seen.filter(([, url]) => url === '/later').map((s) => s[2]), ['Bearer new']);
});

test('the method, body and headers are sent again', async (t) => {
  const api = await start(t);
  const init = { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } };
  assert.equal(await (await api.fetch(`${api.url}/text`, init)).text(), '{"a":1}');
  api.token = 'old';
  assert.equal(await (await api.fetch(new Request(`${api.url}/request`, init))).text(), '{"a":1}');
  assert.equal(api.seen.length, 4);
  assert.ok(api.seen.every(([method, , , body]) => method === 'POST' && body === '{"a":1}'));
});

test('a stream body refreshes the login but is not sent twice', async (t) => {
  const api = await start(t);
  const res = await api.fetch(api.url, { method: 'POST', body: new Blob(['x']).stream(), duplex: 'half' });
  assert.deepEqual([res.status, api.token, api.seen.length], [401, 'new', 1]);
});

test('an ended login calls onLogout once and returns the 401', async (t) => {
  const api = await start(t, (api) => ({ refresh: async () => { api.refreshes++; return false; } }));
  assert.deepEqual(await statuses([api.fetch(api.url), api.fetch(api.url), api.fetch(`${api.url}/?delay=100`)]), [401, 401, 401]);
  assert.deepEqual([api.refreshes, api.logouts], [1, 1]);
});

test('a failed refresh rejects, does not log out, and can be tried again', async (t) => {
  let offline = true;
  const api = await start(t, (api) => ({ refresh: async () => { if (offline) throw new Error('offline'); api.token = 'new'; } }));
  await assert.rejects(api.fetch(api.url), /offline/);
  assert.equal(api.logouts, 0);
  offline = false;
  assert.equal((await api.fetch(api.url)).status, 200);
});

test('a refresh that hangs is stopped', async (t) => {
  let signal;
  const api = await start(t, { timeout: 50, refresh: (o) => { signal = o.signal; return new Promise(() => {}); } });
  await assert.rejects(api.fetch(api.url), { name: 'TimeoutError' });
  assert.equal(signal.aborted, true);
});

test('a request is retried only once', async (t) => {
  const api = await start(t);
  api.valid = 'other';
  assert.equal((await api.fetch(api.url)).status, 401);
  assert.deepEqual([api.seen.length, api.refreshes], [2, 1]);
});

test('other origins never get the token', async (t) => {
  const api = await start(t, { origins: ['https://api.example.com'] });
  assert.equal((await api.fetch(api.url)).status, 401);
  assert.deepEqual([api.seen[0][2], api.refreshes], [undefined, 0]);
});

test('an Authorization header set by the caller is kept', async (t) => {
  const api = await start(t);
  await api.fetch(api.url, { headers: { Authorization: 'Basic abc' } });
  assert.deepEqual([api.seen[0][2], api.refreshes], ['Basic abc', 0]);
});

test('cookie logins work without getToken', async (t) => {
  let ok = false;
  const api = await start(t, (api) => ({
    getToken: undefined,
    fetch: async () => new Response(null, { status: ok ? 200 : 401 }),
    refresh: async () => { api.refreshes++; await wait(10); ok = true; },
  }));
  assert.deepEqual(await statuses([api.fetch(api.url), api.fetch(api.url)]), [200, 200]);
  assert.equal(api.refreshes, 1);
});

test('custom isExpired and authorize', async (t) => {
  const sent = [];
  const api = await start(t, (api) => ({
    fetch: async (_, init) => { sent.push(init.headers.get('x-key')); return Response.json({ expired: api.token === 'old' }); },
    isExpired: async (res) => (await res.clone().json()).expired,
    authorize: (headers, token) => headers.set('x-key', token),
  }));
  assert.deepEqual(await (await api.fetch(api.url)).json(), { expired: false });
  assert.deepEqual(sent, ['old', 'new']);
});
