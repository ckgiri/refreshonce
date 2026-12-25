const isRequest = (input) => typeof Request !== 'undefined' && input instanceof Request;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Returns a fetch function that renews an expired login once and retries. */
export function refreshOnce({
  refresh,
  getToken,
  origins = globalThis.location ? [globalThis.location.origin] : [],
  isExpired = (res) => res.status === 401,
  authorize = (headers, token) => headers.set('Authorization', `Bearer ${token}`),
  onLogout,
  timeout = 15_000,
  name = 'refreshonce',
  fetch: send = (...args) => globalThis.fetch(...args),
}) {
  if (typeof refresh !== 'function') throw new TypeError('refreshOnce needs a refresh function.');
  const allowed = new Set(origins.map((o) => new URL(o).origin));
  let pending; // the renewal in progress, shared by every request
  let renewals = 0;
  let logouts = 0;
  let attempts = 0;

  // Without a readable token, tabs share the time of the last renewal.
  const lastRenewal = () => { try { return Number(localStorage.getItem(name)); } catch { return 0; } };
  const noteRenewal = () => { try { localStorage.setItem(name, Date.now()); } catch { /* storage blocked */ } };

  /**
   * Lets one tab renew at a time. Browsers share storage between tabs with a
   * short delay, so a tab that renewed keeps its turn a little longer.
   */
  function inTurn(work) {
    const locks = globalThis.document && globalThis.navigator?.locks;
    if (!locks) return work(false);
    return new Promise((resolve, reject) => {
      const take = async (waited) => {
        const before = attempts;
        await work(waited).then(resolve, reject);
        if (attempts !== before) await sleep(100);
        return true;
      };
      locks
        .request(name, { ifAvailable: true }, (lock) => lock && take(false))
        .then((done) => done || locks.request(name, () => take(true)))
        .catch(reject);
    });
  }

  async function callRefresh() {
    attempts++;
    const stop = new AbortController();
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new DOMException(`The login was not renewed within ${timeout} ms.`, 'TimeoutError');
        stop.abort(error);
        reject(error);
      }, timeout);
    });
    try {
      return await Promise.race([refresh({ signal: stop.signal }), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Resolves to true when the login is valid again, false when it has ended. */
  async function renew(oldToken, sentAt) {
    const renewedElsewhere = async () =>
      getToken ? (await getToken()) !== oldToken : !!globalThis.document && lastRenewal() > sentAt;
    const ok = await inTurn(async (waited) => {
      for (let i = 0; i < (waited ? 20 : 1); i++) {
        if (i) await sleep(10);
        if (await renewedElsewhere()) return true;
      }
      if ((await callRefresh()) === false) return false;
      if (!getToken && globalThis.document) noteRenewal();
      return true;
    });
    if (ok) renewals++;
    else {
      logouts++;
      await onLogout?.();
    }
    return ok;
  }

  return async function fetchWithLogin(input, init) {
    const url = new URL(isRequest(input) ? input.url : input, globalThis.location?.href);
    const baseHeaders = init?.headers ?? (isRequest(input) ? input.headers : undefined);
    // Never send the token to another site, or replace one set by the caller.
    if (!allowed.has(url.origin) || new Headers(baseHeaders).has('authorization')) return send(input, init);

    if (pending) await pending.catch(() => {});
    const before = { renewals, logouts, sentAt: Date.now() };
    const token = await getToken?.();

    const attempt = (token) => {
      const headers = new Headers(baseHeaders);
      if (token) authorize(headers, token);
      return send(isRequest(input) ? input.clone() : input, { ...init, headers });
    };

    const res = await attempt(token);
    if (!(await isExpired(res)) || logouts !== before.logouts) return res;

    const stillOld = !getToken || (await getToken()) === token;
    if (renewals === before.renewals && stillOld) {
      pending ??= renew(token, before.sentAt).finally(() => { pending = undefined; });
      if (!(await pending)) return res;
    }
    // A stream can only be sent once.
    if (typeof ReadableStream !== 'undefined' && init?.body instanceof ReadableStream) return res;
    res.body?.cancel().catch(() => {});
    return attempt(await getToken?.());
  };
}
