export interface RefreshOnceOptions {
  /**
   * Renews the login and stores the result. Return `false` when the user must log in again.
   * An error means "try again later" and is passed to the requests that were waiting.
   * Use plain `fetch` here, never the function returned by `refreshOnce`.
   */
  refresh: (options: { signal: AbortSignal }) => unknown | Promise<unknown>;
  /** Returns the current access token. Leave out for cookie logins. */
  getToken?: () => string | null | undefined | Promise<string | null | undefined>;
  /** Origins that may receive the token. Default: the origin of the page. */
  origins?: string[];
  /** Decides whether a response means the login has expired. Default: status 401. */
  isExpired?: (response: Response) => boolean | Promise<boolean>;
  /** Adds the token to a request. Default: `Authorization: Bearer <token>`. */
  authorize?: (headers: Headers, token: string) => void;
  /** Called when `refresh` returns `false`. */
  onLogout?: () => void | Promise<void>;
  /** Longest time for a renewal, in milliseconds. Default: 15000. */
  timeout?: number;
  /** Name shared by tabs of the same app. Default: `refreshonce`. */
  name?: string;
  /** The fetch function to use. Default: the global one. */
  fetch?: typeof globalThis.fetch;
}

export function refreshOnce(options: RefreshOnceOptions): typeof globalThis.fetch;
