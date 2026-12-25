import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import * as playwright from 'playwright-core';

// BROWSER can be msedge, chrome, firefox or webkit.
const name = process.env.BROWSER ?? 'msedge';
const lib = readFileSync(new URL('../index.js', import.meta.url));

let browser;
before(async () => {
  browser = await (playwright[name]?.launch() ?? playwright.chromium.launch({ channel: name }));
});
after(() => browser?.close());

const modes = {
  storage: `getToken: () => localStorage.token, refresh: async () => { localStorage.token = await renew(); }`,
  memory: `getToken: () => window.token, refresh: async () => { window.token = await renew(); }`,
  cookie: `refresh: async () => { await renew(); }`,
};

/** Opens two tabs. Each refresh token works once, as with token rotation. */
async function twoTabs(t, mode) {
  const site = { version: 1, refreshes: 0, active: 0, overlap: false };
  const server = createServer(async (req, res) => {
    const cookie = req.headers.cookie ?? '';
    if (req.url === '/lib.js') { res.setHeader('content-type', 'text/javascript'); return res.end(lib); }
    if (req.url === '/refresh') {
      site.refreshes++;
      if (site.active++) site.overlap = true;
      await new Promise((r) => setTimeout(r, 150));
      site.active--;
      if (!cookie.includes(`refresh=${site.version};`) && !cookie.endsWith(`refresh=${site.version}`)) { res.statusCode = 403; return res.end(); }
      site.version++;
      res.setHeader('set-cookie', [`refresh=${site.version}`, `session=${site.version}`]);
      return res.end(`t${site.version}`);
    }
    if (req.url.startsWith('/api')) {
      const token = req.headers.authorization?.slice(8) ?? cookie.match(/session=(\d+)/)?.[1];
      res.statusCode = Number(token) >= 2 ? 200 : 401; // access tokens stay valid until they expire
      return res.end();
    }
    res.setHeader('content-type', 'text/html');
    if (!cookie) res.setHeader('set-cookie', ['refresh=1', 'session=1']);
    res.end(`<script type="module">import { refreshOnce } from '/lib.js';
localStorage.token ??= 't1'; window.token = 't1';
const renew = async () => { const r = await fetch('/refresh', { method: 'POST' }); if (!r.ok) throw new Error('refresh token used twice'); return r.text(); };
const api = refreshOnce({ ${modes[mode]} });
window.run = () => Promise.all([1, 2, 3, 4, 5].map((i) => api('/api/' + i).then((r) => r.status)));</script>`);
  });
  await new Promise((r) => server.listen(0, r));
  const context = await browser.newContext();
  t.after(async () => { await context.close(); server.closeAllConnections(); server.close(); });
  const tabs = [await context.newPage(), await context.newPage()];
  for (const tab of tabs) {
    await tab.goto(`http://localhost:${server.address().port}/`);
    await tab.waitForFunction(() => window.run);
  }
  site.results = await Promise.all(tabs.map((tab) => tab.evaluate(() => run())));
  return site;
}

for (const [mode, refreshes] of [['storage', 1], ['cookie', 1], ['memory', 2]]) {
  test(`${mode}: ten requests in two tabs refresh ${refreshes === 1 ? 'once' : 'one after another'}`, async (t) => {
    const site = await twoTabs(t, mode);
    assert.deepEqual(site.results, [Array(5).fill(200), Array(5).fill(200)]);
    assert.equal(site.refreshes, refreshes);
    assert.equal(site.overlap, false);
  });
}
