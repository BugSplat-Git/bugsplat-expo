import type { BugSplatBreadcrumbsOptions } from '../BugsplatExpo.types';
import { formatConsole } from '../breadcrumbSources';
import { urlWithoutQuery } from '../networkBreadcrumbs';
import { readBsb } from './helpers/readBsb';

type Breadcrumbs = typeof import('../breadcrumbs');
type Sources = typeof import('../breadcrumbSources');

// Like the JavaScript runtime, each test starts with fresh modules.
let crumbs: Breadcrumbs;
let sources: Sources;
let setForeground: (foreground: boolean) => void;

function load(): void {
  jest.isolateModules(() => {
    crumbs = require('../breadcrumbs');
    sources = require('../breadcrumbSources');
  });
}

function start(options: BugSplatBreadcrumbsOptions = {}): void {
  sources.startBreadcrumbSources(options, (listener) => {
    setForeground = listener;
    return () => (setForeground = () => {});
  });
  crumbs.startBreadcrumbs(options, '1.2.3');
}

function entries() {
  const bytes = crumbs.readBreadcrumbs();
  return bytes ? readBsb(bytes).entries : [];
}
const messages = () => entries().map((e) => e.message);

/** The file as native code has it on disk. */
function makeStorage() {
  let file: Uint8Array | null = null;
  return {
    readBreadcrumbs: () => file?.slice() ?? null,
    writeBreadcrumbs: (offset: number, bytes: Uint8Array) => {
      file ??= new Uint8Array(bytes.length);
      file.set(bytes, offset);
    },
  };
}

const original = { fetch: globalThis.fetch, warn: console.warn, error: console.error, log: console.log };
let warn: jest.Mock;
let error: jest.Mock;

beforeEach(() => {
  console.warn = warn = jest.fn();
  console.error = error = jest.fn();
  console.log = jest.fn();
  load();
});

afterEach(() => {
  sources.stopBreadcrumbSources();
  Object.assign(console, { warn: original.warn, error: original.error, log: original.log });
  globalThis.fetch = original.fetch;
  delete (globalThis as any).XMLHttpRequest;
});

describe('addBreadcrumb', () => {
  it('keeps the message, level, category, and plain data', () => {
    start();
    crumbs.addBreadcrumb('Opened settings', {
      category: 'ui',
      level: 'warning',
      data: { tab: 'privacy', n: 2, on: true, nested: {}, bad: NaN } as any,
    });
    crumbs.addBreadcrumb('Plain');
    expect(entries()).toMatchObject([
      { message: 'Opened settings', category: 'ui', level: 'warning', data: { tab: 'privacy', n: 2, on: true } },
      { message: 'Plain', category: 'default', level: 'info' },
    ]);
    expect(entries()[0]!.timeMs).toBeGreaterThan(Date.now() - 5000);
  });

  it('keeps the latest 256', () => {
    start();
    for (let i = 1; i <= 300; i++) crumbs.addBreadcrumb(`line ${i}`);
    expect(messages()).toHaveLength(256);
    expect(messages()[0]).toBe('line 45');
    expect(messages().at(-1)).toBe('line 300');
  });

  it('keeps entries from before init() when breadcrumbs are turned on, through beforeAdd', () => {
    crumbs.addBreadcrumb('early');
    crumbs.addBreadcrumb('secret');
    start({ beforeAdd: (b) => (b.message === 'secret' ? null : b) });
    expect(messages()).toEqual(['early']);
  });

  it('keeps nothing while off, and starts empty when turned on again', () => {
    crumbs.addBreadcrumb('early');
    crumbs.stopBreadcrumbs();
    crumbs.addBreadcrumb('off');
    expect(crumbs.readBreadcrumbs()).toBeNull();
    start();
    expect(messages()).toEqual([]);
  });
});

describe('beforeAdd', () => {
  it('can drop, replace, edit in place, or keep a breadcrumb', () => {
    start({
      beforeAdd: (b) => {
        if (b.message === 'drop') return null;
        if (b.message === 'replace') return { ...b, message: 'replaced', level: 'error' };
        if (b.message === 'edit') Object.assign(b, { message: 'edited', timeMs: NaN });
      },
    });
    ['drop', 'replace', 'edit', 'keep'].forEach((m) => crumbs.addBreadcrumb(m));
    expect(entries()).toMatchObject([{ message: 'replaced', level: 'error' }, { message: 'edited' }, { message: 'keep' }]);
    expect(entries()[1]!.timeMs).toBeGreaterThan(Date.now() - 5000);
  });

  it('drops the breadcrumb when it throws, warns once, and records neither its logs nor its own adds', () => {
    start({
      beforeAdd: () => {
        console.error('from the filter');
        crumbs.addBreadcrumb('nested');
        throw new Error('oops');
      },
    });
    crumbs.addBreadcrumb('a');
    crumbs.addBreadcrumb('b');
    expect(messages()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('the file on disk', () => {
  it('is complete after every entry', () => {
    const storage = makeStorage();
    crumbs.startBreadcrumbs({}, '1.2.3', storage);
    expect(storage.readBreadcrumbs()).toBeNull();
    ['a', 'a', 'b'].forEach((message, i) => {
      crumbs.addBreadcrumb(message);
      expect(readBsb(storage.readBreadcrumbs()!).entries).toHaveLength([1, 1, 2][i]!);
    });
    const read = readBsb(storage.readBreadcrumbs()!);
    expect(read).toMatchObject({ sdk: 'expo', sdkVersion: '1.2.3', entries: [{ repeat: 2 }, { repeat: 1 }] });
  });

  it('is continued after a JavaScript reload', () => {
    const storage = makeStorage();
    crumbs.startBreadcrumbs({}, '1.2.3', storage);
    crumbs.addBreadcrumb('before');
    load();
    crumbs.startBreadcrumbs({}, '1.2.3', storage);
    crumbs.addBreadcrumb('after');
    expect(readBsb(storage.readBreadcrumbs()!).entries.map((e) => e.message)).toEqual(['before', 'after']);
  });
});

describe('a damaged file on disk', () => {
  it.each([0, 300])('is replaced when only %d bytes were written before a reload', (length) => {
    const storage = makeStorage();
    let file: Uint8Array | null = new Uint8Array(length);
    const readBreadcrumbs = () => file;
    crumbs.startBreadcrumbs({}, '1.2.3', { ...storage, readBreadcrumbs });
    file = null;
    crumbs.addBreadcrumb('after');
    expect(messages()).toEqual(['after']);
    expect(readBsb(storage.readBreadcrumbs()!).entries).toHaveLength(1);
  });
});

describe('automatic breadcrumbs', () => {
  it('records console warnings and errors, and still calls the original', () => {
    start();
    console.log('not kept');
    console.warn('Low on %s', 'space', { free: 3 });
    console.error(new TypeError('bad'));
    expect(entries()).toMatchObject([
      { category: 'log', level: 'warning', message: 'Low on space {"free":3}' },
      { category: 'log', level: 'error', message: 'TypeError: bad' },
    ]);
    expect(warn).toHaveBeenCalledWith('Low on %s', 'space', { free: 3 });
  });

  it('leaves out what the SDK logs', () => {
    start({ logLevel: 'debug' });
    console.warn('[@bugsplat/expo] Something');
    console.log('BugSplat POST response body:', {});
    console.log('kept');
    expect(messages()).toEqual(['kept']);
  });

  it('survives an argument that cannot be turned into text', () => {
    start();
    const circular: any = {};
    circular.self = circular;
    console.error('a', circular);
    expect(() => console.error(Object.create(null), { toJSON: () => { throw new Error(); }, toString: 1 })).not.toThrow();
    expect(messages()[0]).toBe('a [object Object]');
  });

  it('records the foreground and the background', () => {
    start();
    setForeground(false);
    setForeground(true);
    expect(entries()).toMatchObject([
      { category: 'lifecycle', message: 'App in the background' },
      { category: 'lifecycle', message: 'App in the foreground' },
    ]);
  });

  it('records failed fetch() calls without credentials or query string', async () => {
    const answers: Record<string, () => Promise<unknown>> = {
      ok: async () => ({ status: 200 }),
      missing: async () => ({ status: 404 }),
      broken: async () => ({ status: 503 }),
      down: () => Promise.reject(new TypeError('Network request failed')),
      leaky: () => Promise.reject(new TypeError('cannot reach https://a.test/?token=1')),
    };
    globalThis.fetch = jest.fn((url: string) => answers[new URL(url).pathname.slice(1)]!()) as any;
    start();
    const get = (path: string, init?: RequestInit) => fetch(`https://me:pw@a.test/${path}?token=1#x`, init);
    expect(await get('ok')).toEqual({ status: 200 });
    expect(await get('missing', { method: 'post' })).toEqual({ status: 404 });
    await get('broken');
    await expect(get('down')).rejects.toThrow('Network request failed');
    await expect(get('leaky')).rejects.toThrow();
    const aborted = AbortSignal.abort();
    await expect(get('down', { signal: aborted })).rejects.toThrow();
    expect(entries()).toMatchObject([
      { level: 'warning', message: 'Request failed: POST https://a.test/missing', data: { status: 404, api: 'fetch' } },
      { level: 'error', message: 'Request failed: GET https://a.test/broken', data: { status: 503 } },
      { level: 'error', data: { error: 'Network request failed' } },
      { level: 'error', data: { error: 'TypeError' } },
    ]);
    expect(entries()).toHaveLength(4);
    expect(JSON.stringify(entries())).not.toMatch(/token|pw/);
  });

  it('records failed XMLHttpRequests, once when fetch() sends them', async () => {
    class FakeXhr extends EventTarget {
      status = 0;
      url = '';
      open(_method: string, url: string) { this.url = url; }
      send() {
        setTimeout(() => {
          this.status = Number(this.url.split('/').pop());
          this.dispatchEvent(new Event(this.status ? 'load' : 'error'));
        });
      }
    }
    (globalThis as any).XMLHttpRequest = FakeXhr;
    const sendXhr = (status: number) =>
      new Promise<any>((resolve) => {
        const xhr = new (globalThis as any).XMLHttpRequest();
        xhr.open('GET', `https://a.test/${status}`);
        xhr.addEventListener('load', () => resolve({ status }));
        xhr.addEventListener('error', () => resolve({ status }));
        xhr.send();
      });
    globalThis.fetch = (() => sendXhr(500)) as any;
    start();
    await sendXhr(200);
    await sendXhr(404);
    await sendXhr(0);
    await fetch('https://a.test/500');
    expect(entries()).toMatchObject([
      { data: { status: 404, api: 'xhr' } },
      { data: { error: 'Network error', api: 'xhr' } },
      { data: { status: 500, api: 'fetch' } },
    ]);
    expect(entries()).toHaveLength(3);
  });

  it('never records data: and blob: URLs, whose content is in the URL', async () => {
    globalThis.fetch = jest.fn(() => Promise.reject(new TypeError('failed'))) as any;
    start();
    for (const url of ['data:text/plain,secret', ' DA\nta:text/plain,secret', 'blob:https://a.test/1']) {
      await expect(fetch(url)).rejects.toThrow();
    }
    expect(entries()).toEqual([]);
  });

  it('ignores a request that finishes after network breadcrumbs were turned off', async () => {
    let finish: (response: unknown) => void = () => {};
    globalThis.fetch = jest.fn(() => new Promise((resolve) => (finish = resolve))) as any;
    start();
    const response = fetch('https://a.test/slow');
    start({ automatic: { network: false } });
    finish({ status: 500 });
    await response;
    expect(entries()).toEqual([]);
  });

  it('turns off one by one', async () => {
    const plain = jest.fn(async () => ({ status: 500 })) as any;
    globalThis.fetch = plain;
    start({ automatic: { console: false, network: false, lifecycle: false } });
    expect(console.error).toBe(error);
    expect(globalThis.fetch).toBe(plain);
  });

  it('does not double after another init(), and puts the originals back when stopped', () => {
    const plain = jest.fn() as any;
    globalThis.fetch = plain;
    start();
    start();
    console.error('once');
    expect(entries()).toMatchObject([{ message: 'once', repeat: 1 }]);
    sources.stopBreadcrumbSources();
    expect(console.error).toBe(error);
    expect(globalThis.fetch).toBe(plain);
  });

  it('records once when another library has wrapped console in between', () => {
    start();
    const ours = console.error;
    console.error = (...args: unknown[]) => ours(...args);
    start();
    console.error('once');
    expect(entries()).toMatchObject([{ message: 'once', repeat: 1 }]);
  });
});

describe('formatConsole', () => {
  it.each([
    [['a %s c', 'b', 4], 'a b c 4'],
    [['100%% of %d%c', 5, 'color: red'], '100% of 5'],
    [['%s'], '%s'],
    [[undefined, null, [1]], 'undefined null [1]'],
  ])('%j', (args, expected) => {
    expect(formatConsole(args as unknown[])).toBe(expected);
  });
});

describe('urlWithoutQuery', () => {
  it.each([
    ['https://a.test/b?c=1#d', 'https://a.test/b'],
    ['https://me:p@ss@a.test/b', 'https://a.test/b'],
    ['https:/me:pw@a.test/b', 'https:/a.test/b'],
    ['https:\\\\me:pw@a.test\\b', 'https:\\\\a.test\\b'],
    [' ht\ntps://me:pw@a.test', 'https://a.test'],
    ['//me:pw@a.test/b', '//a.test/b'],
    ['/api/users/me@a.test?x', '/api/users/me@a.test'],
    ['custom://me:p\\w@a/b', 'custom://a/b'],
  ])('%s', (url, expected) => {
    expect(urlWithoutQuery(url)).toBe(expected);
  });
});
