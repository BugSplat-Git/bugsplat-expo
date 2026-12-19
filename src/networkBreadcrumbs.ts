import { addBreadcrumb } from './breadcrumbs';

type Outcome = { status: number } | { error: string };

interface Target {
  method: string;
  url: string;
}

interface NetworkScope {
  fetch?: unknown;
  XMLHttpRequest?: { prototype: XMLHttpRequest };
}

/**
 * The URL as a URL parser reads it: tabs and newlines anywhere, and spaces and control characters
 * at either end, are not part of it.
 */
function cleanUrl(url: string): string {
  // eslint-disable-next-line no-control-regex
  return url.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, '');
}

/** The URL without its credentials, query string and fragment. */
export function urlWithoutQuery(url: string): string {
  const base = cleanUrl(url).split(/[?#]/)[0]!;
  // For http(s) and the like, any run of slashes or backslashes after the scheme, even none, is
  // the start of the host, and either ends it. After another scheme only `//` starts the host.
  const [, prefix = '', authority = '', path] =
    /^((?:https?|wss?|ftp|file):[\\/]*)([^/\\]*)(.*)$/is.exec(base) ??
    /^((?:[a-z][\w+.-]*:)?\/\/)([^/]*)(.*)$/is.exec(base) ??
    /^((?:[a-z][\w+.-]*:)?[\\/]{2})?([^/\\]*)(.*)$/is.exec(base)!;
  // A password can contain an `@` too, so the last one ends the credentials.
  return prefix + authority.slice(authority.lastIndexOf('@') + 1) + path;
}

// Words only, such as "Network request failed": nothing that could be a URL or a token.
const PLAIN_MESSAGE = /^[A-Za-z][A-Za-z ,.'-]{0,79}$/;

/** What is kept of a request's error. Its message can carry the URL, query string and all. */
function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return 'Error';
  }
  return PLAIN_MESSAGE.test(error.message) ? error.message : error.name;
}

/** Leaves a breadcrumb for a request that failed. Headers and bodies are never read. */
function note({ method, url }: Target, outcome: Outcome, api: string): void {
  const failed = 'error' in outcome || outcome.status >= 400;
  if (!failed || /^(data|blob):/i.test(cleanUrl(url))) {
    return;
  }
  addBreadcrumb(`Request failed: ${method.toUpperCase()} ${urlWithoutQuery(url)}`, {
    category: 'network',
    level: 'status' in outcome && outcome.status < 500 ? 'warning' : 'error',
    data: { ...outcome, api },
  });
}

/** Leaves a breadcrumb for each failed `fetch()` and `XMLHttpRequest`. Returns a function that undoes it. */
export function installNetworkBreadcrumbs(scope: NetworkScope): () => void {
  let active = true;
  // A request can finish after this was undone.
  const record: typeof note = (...args) => {
    if (active) note(...args);
  };
  // React Native's own fetch() sends an XMLHttpRequest before it returns: record it once.
  let insideFetch = false;
  const undo: (() => void)[] = [() => (active = false)];
  const replace = <T extends object, K extends keyof T>(owner: T, name: K, wrapped: T[K]) => {
    const original = owner[name];
    owner[name] = wrapped;
    undo.push(() => {
      if (owner[name] === wrapped) {
        owner[name] = original;
      }
    });
  };

  const originalFetch = scope.fetch;
  if (typeof originalFetch === 'function') {
    replace(scope, 'fetch', function (this: unknown, input: any, init?: any, ...rest: unknown[]) {
      let result: Promise<Response>;
      insideFetch = true;
      try {
        result = originalFetch.call(this, input, init, ...rest);
      } finally {
        insideFetch = false;
      }
      if (!active || typeof result?.then !== 'function') {
        return result;
      }
      const isRequest = typeof input?.url === 'string';
      const target = {
        method: String(init?.method ?? (isRequest ? input.method : undefined) ?? 'GET'),
        url: isRequest ? input.url : String(input),
      };
      const signal = init?.signal ?? (isRequest ? input.signal : undefined);
      return result.then(
        (response) => {
          record(target, { status: response?.status }, 'fetch');
          return response;
        },
        (error: unknown) => {
          // The app canceled it.
          if (!signal?.aborted) {
            record(target, { error: describeError(error) }, 'fetch');
          }
          throw error;
        }
      );
    });
  }

  const prototype = scope.XMLHttpRequest?.prototype;
  if (prototype) {
    const targets = new WeakMap<XMLHttpRequest, Target>();
    const { open, send } = prototype;
    replace(prototype, 'open', function (this: XMLHttpRequest, ...args: unknown[]) {
      targets.set(this, { method: String(args[0]), url: String(args[1]) });
      return (open as (...args: unknown[]) => void).apply(this, args);
    } as typeof open);
    replace(prototype, 'send', function (this: XMLHttpRequest, body) {
      const target = targets.get(this);
      if (active && target && !insideFetch) {
        let done = false;
        const finish = (outcome?: Outcome) => {
          if (!done && outcome) record(target, outcome, 'xhr');
          done = true;
        };
        this.addEventListener('load', () => finish({ status: this.status }));
        this.addEventListener('error', () => finish({ error: 'Network error' }));
        this.addEventListener('timeout', () => finish({ error: 'Timeout' }));
        this.addEventListener('abort', () => finish());
      }
      return send.call(this, body);
    });
  }

  return () => undo.forEach((stop) => stop());
}
