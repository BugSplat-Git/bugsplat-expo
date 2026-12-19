jest.mock('expo-blob', () => {});

const mockFileBytes = jest.fn();
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation((uri: string) => ({ bytes: () => mockFileBytes(uri) })),
}));

const mockExpoFetch = jest.fn();
jest.mock('expo/fetch', () => ({
  fetch: mockExpoFetch,
}));

const mockSubscription = { remove: jest.fn() };
const mockModule = {
  init: jest.fn().mockResolvedValue(undefined),
  setUser: jest.fn(),
  setAttribute: jest.fn(),
  removeAttribute: jest.fn(),
  addAttachment: jest.fn(),
  removeAttachment: jest.fn(),
  addListener: jest.fn().mockReturnValue(mockSubscription),
  pauseReplay: jest.fn(),
  resumeReplay: jest.fn(),
  readReplay: jest.fn(),
  readBreadcrumbs: jest.fn().mockReturnValue(null),
  writeBreadcrumbs: jest.fn(),
  crash: jest.fn(),
  hang: jest.fn(),
};

// React Native's ErrorUtils and Hermes' rejection tracker, as the module sees
// them at runtime.
const previousGlobalHandler = jest.fn();
let installedGlobalHandler: ((error: unknown, isFatal?: boolean) => void) | undefined;
const mockErrorUtils = {
  getGlobalHandler: jest.fn(() => previousGlobalHandler),
  setGlobalHandler: jest.fn((handler: (error: unknown, isFatal?: boolean) => void) => {
    installedGlobalHandler = handler;
  }),
};
let rejectionTracker:
  | { onUnhandled: (id: number, rejection: unknown) => void; onHandled: (id: number) => void }
  | undefined;
const mockHermesInternal = {
  hasPromise: () => true,
  enablePromiseRejectionTracker: jest.fn((options: typeof rejectionTracker) => {
    rejectionTracker = options;
  }),
};
(globalThis as any).ErrorUtils = mockErrorUtils;
(globalThis as any).HermesInternal = mockHermesInternal;

jest.mock('../BugsplatExpoModule', () => ({
  __esModule: true,
  default: mockModule,
}));

const mockAppStateListeners: ((state: string) => void)[] = [];
jest.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: jest.fn((_type: string, listener: (state: string) => void) => {
      mockAppStateListeners.push(listener);
      return { remove: () => mockAppStateListeners.splice(mockAppStateListeners.indexOf(listener), 1) };
    }),
  },
  Platform: {
    OS: 'ios',
    constants: {
      osVersion: '18.1',
      reactNativeVersion: { major: 0, minor: 88, patch: 0, prerelease: null },
    },
  },
}));

const mockBugSplatInstance = {
  post: jest.fn().mockResolvedValue({ error: null, response: {} }),
  postFeedback: jest.fn().mockResolvedValue({
    error: null,
    response: { crash_id: 42, status: 'success', message: 'ok', current_server_time: 0 },
  }),
  setDefaultAppKey: jest.fn(),
  setDefaultUser: jest.fn(),
  setDefaultEmail: jest.fn(),
  setDefaultDescription: jest.fn(),
  setDefaultAttributes: jest.fn(),
  setDefaultEnvironment: jest.fn(),
};

const mockInitReact = jest.fn().mockReturnValue(
  (initializer: (client: typeof mockBugSplatInstance) => void) => {
    initializer(mockBugSplatInstance);
  }
);

jest.mock('@bugsplat/react', () => ({
  init: mockInitReact,
}));

import {
  init,
  post,
  postFeedback,
  setUser,
  setAttribute,
  removeAttribute,
  addAttachment,
  removeAttachment,
  addCrashReportListener,
  addBreadcrumb,
  pauseReplay,
  resumeReplay,
  crash,
  hang,
} from '../BugsplatExpo';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compactReplay } from '../replay';
import { readBsb } from './helpers/readBsb';
import { FATAL_REPORT_TIMEOUT_MS } from '../globalHandlers';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function postedPart(fn: jest.Mock) {
  const options = fn.mock.calls[0][1];
  return options.attachments[0].data;
}

describe('BugsplatExpo (native)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('init', () => {
    it('calls native init with database, application, version', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect(mockModule.init).toHaveBeenCalledWith(
        'test-db',
        'MyApp',
        '1.0.0',
        undefined
      );
    });

    it('injects expo/fetch into the JS client', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect((mockBugSplatInstance as any)._fetch).toBe(mockExpoFetch);
    });

    it('also initializes a JS client so HTTP-only APIs (feedback) work', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect(mockInitReact).toHaveBeenCalledWith({
        database: 'test-db',
        application: 'MyApp',
        version: '1.0.0',
      });
    });

    it('converts file:// attachment URIs to paths and drops invalid ones', async () => {
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation();
      await init('test-db', 'MyApp', '1.0.0', {
        attachments: ['file:///data/user/0/app/files/My%20Log.txt', '/abs/state.json', 'relative.txt'],
      });
      expect(mockModule.init).toHaveBeenCalledWith('test-db', 'MyApp', '1.0.0', {
        attachments: ['/data/user/0/app/files/My Log.txt', '/abs/state.json'],
      });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('relative.txt'));
      warnSpy.mockRestore();
    });

    it('sets the React Native version and OS as the JS client\'s environment', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect(mockBugSplatInstance.setDefaultEnvironment).toHaveBeenCalledWith(
        'React Native 0.88.0 iOS 18.1'
      );
    });

    it('initializes with a bugsplat version that has no setDefaultEnvironment', async () => {
      const { setDefaultEnvironment } = mockBugSplatInstance;
      delete (mockBugSplatInstance as any).setDefaultEnvironment;
      try {
        await init('test-db', 'MyApp', '1.0.0', { appKey: 'key123' });
        expect(mockBugSplatInstance.setDefaultAppKey).toHaveBeenCalledWith('key123');
      } finally {
        mockBugSplatInstance.setDefaultEnvironment = setDefaultEnvironment;
      }
    });

    it('passes options to native init', async () => {
      const options = {
        appKey: 'key123',
        userName: 'Alice',
        userEmail: 'alice@example.com',
      };
      await init('test-db', 'MyApp', '1.0.0', options);
      expect(mockModule.init).toHaveBeenCalledWith(
        'test-db',
        'MyApp',
        '1.0.0',
        options
      );
    });
  });

  describe('post', () => {
    it('posts an Error via JS client', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const error = new Error('something failed');
      const result = await post(error);
      expect(result).toEqual({ success: true });
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(error, undefined);
    });

    it('returns the crash ID and report URL from the server response', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      mockBugSplatInstance.post.mockResolvedValueOnce({
        error: null,
        response: {
          crash_id: 321,
          url: 'https://app.bugsplat.com/v2/crash?database=test-db&id=321',
          status: 'success',
          message: 'ok',
          current_server_time: 0,
        },
      } as any);
      const result = await post(new Error('x'));
      expect(result).toEqual({
        success: true,
        crashId: 321,
        url: 'https://app.bugsplat.com/v2/crash?database=test-db&id=321',
      });
    });

    it('posts a string error by wrapping in Error', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      await post('string error');
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'string error' }),
        undefined
      );
    });

    it('passes options to JS client post', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const options = { user: 'Bob', email: 'bob@example.com' };
      await post('test', options);
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.any(Error),
        options
      );
    });

    it('converts a Uint8Array attachment into a named expo/fetch bytes part', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const data = new Uint8Array([1, 2, 3]);
      await post(new Error('x'), { attachments: [{ filename: 'state.bin', data }] });

      const part = postedPart(mockBugSplatInstance.post);
      expect(part).not.toBeInstanceOf(Uint8Array);
      expect(part.name).toBe('state.bin');
      expect(part.type).toBe('application/octet-stream');
      await expect(part.bytes()).resolves.toBe(data);
    });

    it('converts a { uri } file ref into a bytes part read from the file system', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const fileBytes = new Uint8Array([9, 8, 7]);
      mockFileBytes.mockResolvedValue(fileBytes);
      await post(new Error('x'), {
        attachments: [{ filename: 'shot.png', data: { uri: 'file:///cache/shot.png', type: 'image/png' } }],
      });

      const part = postedPart(mockBugSplatInstance.post);
      expect(part).not.toHaveProperty('uri');
      expect(part.name).toBe('shot.png');
      expect(part.type).toBe('image/png');
      await expect(part.bytes()).resolves.toBe(fileBytes);
      expect(mockFileBytes).toHaveBeenCalledWith('file:///cache/shot.png');
    });

    it('names a blob-like attachment that is not a global Blob', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const bytes = new Uint8Array([4, 5]);
      const expoBlob = { type: 'text/plain', size: 2, bytes: async () => bytes };
      await post(new Error('x'), {
        attachments: [{ filename: 'log.txt', data: expoBlob as unknown as Blob }],
      });

      const part = postedPart(mockBugSplatInstance.post);
      expect(part.name).toBe('log.txt');
      expect(part.type).toBe('text/plain');
      await expect(part.bytes()).resolves.toBe(bytes);
    });

    it('passes a global Blob attachment through unchanged', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const attachments = [{ filename: 'componentStack.txt', data: new Blob(['stack']) }];
      await post(new Error('x'), { attachments });
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ attachments })
      );
    });

    it('forwards attributes to JS client post', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const attributes = { route: 'home', channel: 'beta' };
      await post(new Error('x'), { attributes });
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({ attributes })
      );
    });

    it('returns failure if init was not called', async () => {
      jest.resetModules();
      const { post: isolatedPost } = await import('../BugsplatExpo');
      const result = await isolatedPost(new Error('test'));
      expect(result).toEqual({ success: false, error: expect.any(String) });
    });

    it('returns failure when JS client post fails', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      mockBugSplatInstance.post.mockRejectedValueOnce(new Error('network error'));
      const result = await post('test');
      expect(result).toEqual({ success: false, error: 'network error' });
    });

    it('returns failure when JS client post returns error', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      mockBugSplatInstance.post.mockResolvedValueOnce({ error: new Error('server error') });
      const result = await post('test');
      expect(result).toEqual({ success: false, error: 'server error' });
    });
  });

  describe('setUser', () => {
    it('calls native setUser', () => {
      setUser('Alice', 'alice@example.com');
      expect(mockModule.setUser).toHaveBeenCalledWith(
        'Alice',
        'alice@example.com'
      );
    });

    it('also syncs to JS client so feedback defaults stay in sync', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      setUser('Alice', 'alice@example.com');
      expect(mockBugSplatInstance.setDefaultUser).toHaveBeenCalledWith('Alice');
      expect(mockBugSplatInstance.setDefaultEmail).toHaveBeenCalledWith('alice@example.com');
    });
  });

  describe('setAttribute', () => {
    it('calls native setAttribute', () => {
      setAttribute('version', '2.0');
      expect(mockModule.setAttribute).toHaveBeenCalledWith('version', '2.0');
    });

    it('also syncs to JS client', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      setAttribute('env', 'prod');
      expect(mockBugSplatInstance.setDefaultAttributes).toHaveBeenCalledWith(
        expect.objectContaining({ env: 'prod' })
      );
    });
  });

  describe('removeAttribute', () => {
    it('calls native removeAttribute', () => {
      removeAttribute('version');
      expect(mockModule.removeAttribute).toHaveBeenCalledWith('version');
    });
  });

  describe('postFeedback', () => {
    it('fails cleanly if init was not called', async () => {
      jest.resetModules();
      const { postFeedback: isolated } = await import('../BugsplatExpo');
      const result = await isolated('title');
      expect(result).toEqual({ success: false, error: expect.any(String) });
    });

    it('posts feedback via the JS client', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const result = await postFeedback('Login button broken', {
        description: 'Nothing happens when I tap it',
      });
      expect(result).toEqual({ success: true, crashId: 42 });
      expect(mockBugSplatInstance.postFeedback).toHaveBeenCalledWith(
        'Login button broken',
        { description: 'Nothing happens when I tap it' }
      );
    });

    it('converts { uri } file refs into expo/fetch bytes parts', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      await postFeedback('Bug', {
        attachments: [{ filename: 'shot.png', data: { uri: 'file:///cache/shot.png', type: 'image/png' } }],
      });

      const part = postedPart(mockBugSplatInstance.postFeedback);
      expect(part).not.toHaveProperty('uri');
      expect(part.name).toBe('shot.png');
      expect(part.type).toBe('image/png');
      expect(typeof part.bytes).toBe('function');
    });

    it('passes through user/email/appKey overrides', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      await postFeedback('subject', {
        user: 'u',
        email: 'e',
        appKey: 'k',
        description: 'd',
      });
      expect(mockBugSplatInstance.postFeedback).toHaveBeenCalledWith('subject', {
        appKey: 'k',
        user: 'u',
        email: 'e',
        description: 'd',
      });
    });

    it('returns failure when JS client rejects', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      mockBugSplatInstance.postFeedback.mockRejectedValueOnce(new Error('network error'));
      const result = await postFeedback('subject');
      expect(result).toEqual({ success: false, error: 'network error' });
    });

    it('returns failure when server returns an error', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      mockBugSplatInstance.postFeedback.mockResolvedValueOnce({
        error: new Error('server error'),
        response: null,
      });
      const result = await postFeedback('subject');
      expect(result).toEqual({ success: false, error: 'server error' });
    });
  });

  describe('global error handlers', () => {
    beforeAll(async () => {
      await init('test-db', 'MyApp', '1.0.0');
    });

    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('installs the ErrorUtils handler and the Hermes tracker exactly once', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      await init('test-db', 'MyApp', '1.0.0');
      expect(mockErrorUtils.setGlobalHandler).not.toHaveBeenCalled();
      expect(mockHermesInternal.enablePromiseRejectionTracker).not.toHaveBeenCalled();
      expect(installedGlobalHandler).toBeDefined();
      expect(rejectionTracker).toBeDefined();
    });

    it('posts a non-fatal error and calls the previous handler right away', async () => {
      const error = new Error('from a timer');
      installedGlobalHandler!(error, false);
      expect(previousGlobalHandler).toHaveBeenCalledWith(error, false);
      await flush();
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(error, undefined);
    });

    it('waits for a fatal error to be posted before calling the previous handler', async () => {
      let resolvePost!: (value: unknown) => void;
      mockBugSplatInstance.post.mockReturnValueOnce(
        new Promise((resolve) => { resolvePost = resolve; }) as any
      );
      const error = new Error('fatal');
      installedGlobalHandler!(error, true);
      await flush();
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(error, undefined);
      expect(previousGlobalHandler).not.toHaveBeenCalled();
      resolvePost({ error: null, response: {} });
      await flush();
      expect(previousGlobalHandler).toHaveBeenCalledTimes(1);
      expect(previousGlobalHandler).toHaveBeenCalledWith(error, true);
    });

    it('calls the previous handler after a timeout if the fatal post hangs', async () => {
      jest.useFakeTimers();
      try {
        mockBugSplatInstance.post.mockReturnValueOnce(new Promise(() => {}) as any);
        const error = new Error('fatal, offline');
        installedGlobalHandler!(error, true);
        expect(previousGlobalHandler).not.toHaveBeenCalled();
        jest.advanceTimersByTime(FATAL_REPORT_TIMEOUT_MS);
        expect(previousGlobalHandler).toHaveBeenCalledTimes(1);
        expect(previousGlobalHandler).toHaveBeenCalledWith(error, true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('still calls the previous handler when posting throws synchronously', async () => {
      mockBugSplatInstance.post.mockImplementationOnce(() => {
        throw new Error('post exploded');
      });
      const error = new Error('original');
      expect(() => installedGlobalHandler!(error, true)).not.toThrow();
      await flush();
      expect(previousGlobalHandler).toHaveBeenCalledTimes(1);
      expect(previousGlobalHandler).toHaveBeenCalledWith(error, true);
    });

    it('does not report again when the handler is re-entered while reporting', async () => {
      mockBugSplatInstance.post.mockImplementationOnce(() => {
        installedGlobalHandler!(new Error('nested'), false);
        return Promise.resolve({ error: null, response: {} });
      });
      installedGlobalHandler!(new Error('outer'), false);
      await flush();
      expect(mockBugSplatInstance.post).toHaveBeenCalledTimes(1);
      expect(previousGlobalHandler).toHaveBeenCalledTimes(2);
    });

    it('wraps thrown non-Error values', async () => {
      installedGlobalHandler!('a string', false);
      await flush();
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'a string' }),
        undefined
      );
    });

    it('posts unhandled promise rejections', async () => {
      const reason = new Error('rejected');
      rejectionTracker!.onUnhandled(1, reason);
      await flush();
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(reason, undefined);
      expect(() => rejectionTracker!.onHandled(1)).not.toThrow();
    });

    it('does not pass rejections to the previous handler outside __DEV__', async () => {
      rejectionTracker!.onUnhandled(4, new Error('quiet'));
      await flush();
      expect(previousGlobalHandler).not.toHaveBeenCalled();
    });

    it('passes rejections to the previous handler as non-fatal in __DEV__ (LogBox)', async () => {
      (globalThis as any).__DEV__ = true;
      let devTracker: typeof rejectionTracker;
      const devPrevious = jest.fn();
      const savedErrorUtils = (globalThis as any).ErrorUtils;
      const savedHermes = (globalThis as any).HermesInternal;
      (globalThis as any).ErrorUtils = {
        getGlobalHandler: () => devPrevious,
        setGlobalHandler: () => {},
      };
      (globalThis as any).HermesInternal = {
        hasPromise: () => true,
        enablePromiseRejectionTracker: (o: typeof rejectionTracker) => { devTracker = o; },
      };
      try {
        await jest.isolateModulesAsync(async () => {
          const mod = await import('../BugsplatExpo');
          await mod.init('test-db', 'MyApp', '1.0.0');
        });
        const reason = new Error('dev rejection');
        devTracker!.onUnhandled(5, reason);
        await flush();
        expect(devPrevious).toHaveBeenCalledWith(reason, false);
        expect(mockBugSplatInstance.post).toHaveBeenCalledWith(reason, undefined);
      } finally {
        delete (globalThis as any).__DEV__;
        (globalThis as any).ErrorUtils = savedErrorUtils;
        (globalThis as any).HermesInternal = savedHermes;
      }
    });

    it('wraps non-Error rejection reasons', async () => {
      rejectionTracker!.onUnhandled(2, undefined);
      await flush();
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Unhandled promise rejection: undefined' }),
        undefined
      );
    });

    it('stops posting but keeps chaining after init with enableGlobalErrorHandlers: false', async () => {
      await init('test-db', 'MyApp', '1.0.0', { enableGlobalErrorHandlers: false });
      jest.clearAllMocks();
      const error = new Error('ignored');
      installedGlobalHandler!(error, true);
      rejectionTracker!.onUnhandled(3, error);
      await flush();
      expect(mockBugSplatInstance.post).not.toHaveBeenCalled();
      expect(previousGlobalHandler).toHaveBeenCalledWith(error, true);
      await init('test-db', 'MyApp', '1.0.0');
    });

    it('installs nothing when the first init opts out', async () => {
      await jest.isolateModulesAsync(async () => {
        const mod = await import('../BugsplatExpo');
        await mod.init('test-db', 'MyApp', '1.0.0', { enableGlobalErrorHandlers: false });
      });
      expect(mockErrorUtils.setGlobalHandler).not.toHaveBeenCalled();
      expect(mockHermesInternal.enablePromiseRejectionTracker).not.toHaveBeenCalled();
    });
  });

  describe('attachments', () => {
    it('forwards absolute paths to native', () => {
      addAttachment('/data/log.txt');
      removeAttachment('/data/log.txt');
      expect(mockModule.addAttachment).toHaveBeenCalledWith('/data/log.txt');
      expect(mockModule.removeAttachment).toHaveBeenCalledWith('/data/log.txt');
    });

    it('converts file:// URIs to paths', () => {
      addAttachment('file:///var/mobile/Documents/a%20b.log');
      expect(mockModule.addAttachment).toHaveBeenCalledWith('/var/mobile/Documents/a b.log');
    });

    it('throws on relative paths', () => {
      expect(() => addAttachment('logs/app.log')).toThrow('absolute file path');
      expect(mockModule.addAttachment).not.toHaveBeenCalled();
    });
  });

  describe('addCrashReportListener', () => {
    it('subscribes to the native onCrashReport event', () => {
      const listener = jest.fn();
      const sub = addCrashReportListener(listener);
      expect(mockModule.addListener).toHaveBeenCalledWith('onCrashReport', expect.any(Function));

      const forward = mockModule.addListener.mock.calls[0][1];
      forward({ type: 'failed', sessionId: 'abc', error: 'offline' });
      expect(listener).toHaveBeenCalledWith({ type: 'failed', sessionId: 'abc', error: 'offline' });

      sub.remove();
      expect(mockSubscription.remove).toHaveBeenCalled();
    });
  });

  describe('replay', () => {
    const recording = new Uint8Array(readFileSync(join(__dirname, 'fixtures/native-writer.bsr')));
    const clientPost = mockBugSplatInstance.post;

    afterEach(() => {
      mockBugSplatInstance.post = clientPost;
    });

    it('is off by default', async () => {
      await init('test-db', 'MyApp', '1.0.0', { userName: 'fred', replay: false });
      expect(mockModule.init.mock.calls[0][3]).not.toHaveProperty('replay');
      await post(new Error('test'));
      expect(mockModule.readReplay).not.toHaveBeenCalled();
      expect(clientPost.mock.calls[0][1]).toBeUndefined();
    });

    it('passes the resolved options to native', async () => {
      await init('test-db', 'MyApp', '1.0.0', { replay: { intervalMs: 2000 } });
      expect(mockModule.init.mock.calls[0][3].replay).toEqual({
        intervalMs: 2000,
        frameCount: 20,
        slotCapacity: 96 * 1024,
        maxSize: 640,
        sdkVersion: require('../../package.json').version,
      });
    });

    it('attaches the recording to posted errors, after the attachments of the caller', async () => {
      mockModule.readReplay.mockResolvedValueOnce(recording);
      await init('test-db', 'MyApp', '1.0.0', { replay: true });
      await post(new Error('test'), {
        attachments: [{ filename: 'a.txt', data: new Uint8Array([1]) }],
      });
      const { attachments } = clientPost.mock.calls[0][1];
      expect(attachments.map((a: { filename: string }) => a.filename)).toEqual(['a.txt', 'replay.bsr']);
      expect(await attachments[1].data.bytes()).toEqual(compactReplay(recording));
    });

    it('attaches it to errors ErrorBoundary posts, which go straight to the client', async () => {
      mockModule.readReplay.mockResolvedValueOnce(recording);
      await init('test-db', 'MyApp', '1.0.0', { replay: true });
      await mockBugSplatInstance.post(new Error('render'));
      expect(clientPost.mock.calls[0][1].attachments).toHaveLength(1);
    });

    it.each([
      ['there is no frame yet', () => Promise.resolve(null)],
      ['it cannot be read', () => Promise.reject(new Error('disk'))],
    ])('posts without it when %s', async (_name, readReplay) => {
      const warn = jest.spyOn(console, 'warn').mockImplementation();
      mockModule.readReplay.mockImplementationOnce(readReplay);
      await init('test-db', 'MyApp', '1.0.0', { replay: true });
      expect((await post(new Error('test'))).success).toBe(true);
      expect(clientPost.mock.calls[0][1]).toBeUndefined();
      warn.mockRestore();
    });

    it('leaves it out of feedback', async () => {
      await init('test-db', 'MyApp', '1.0.0', { replay: true });
      await postFeedback('Bug');
      expect(mockModule.readReplay).not.toHaveBeenCalled();
    });

    it('forwards pause and resume to native', () => {
      pauseReplay();
      expect(mockModule.pauseReplay).toHaveBeenCalledTimes(1);
      resumeReplay();
      expect(mockModule.resumeReplay).toHaveBeenCalledTimes(1);
    });
  });

  describe('breadcrumbs', () => {
    const { post: clientPost, postFeedback: clientPostFeedback } = mockBugSplatInstance;

    afterEach(async () => {
      Object.assign(mockBugSplatInstance, { post: clientPost, postFeedback: clientPostFeedback });
      await init('test-db', 'MyApp', '1.0.0');
    });

    async function attached(fn: jest.Mock) {
      const attachments = fn.mock.calls[0][1]?.attachments ?? [];
      const file = attachments.find((a: { filename: string }) => a.filename === 'breadcrumbs.bsb');
      return file && readBsb(await file.data.bytes()).entries.map((e) => e.message);
    }

    it('is off by default', async () => {
      const error = console.error;
      await init('test-db', 'MyApp', '1.0.0', { userName: 'fred' });
      expect(mockModule.init.mock.calls[0][3]).not.toHaveProperty('breadcrumbs');
      expect(console.error).toBe(error);
      addBreadcrumb('off');
      await post(new Error('test'));
      expect(mockModule.writeBreadcrumbs).not.toHaveBeenCalled();
      expect(clientPost.mock.calls[0][1]).toBeUndefined();
    });

    it('tells native, without the functions in the options, and writes there', async () => {
      await init('test-db', 'MyApp', '1.0.0', { breadcrumbs: { beforeAdd: (b) => b } });
      expect(mockModule.init.mock.calls[0][3]).toEqual({ breadcrumbs: true });
      addBreadcrumb('Opened settings');
      expect(mockModule.writeBreadcrumbs).toHaveBeenCalledTimes(1);
      addBreadcrumb('Closed settings');
      expect(mockModule.writeBreadcrumbs.mock.calls.map(([offset, bytes]) => [offset, bytes.length])).toEqual([
        [0, 524_480],
        [192 + 2048, 2048],
        [148, 4],
      ]);
    });

    it('attaches them to errors and to feedback, without replay', async () => {
      await init('test-db', 'MyApp', '1.0.0', { breadcrumbs: true });
      addBreadcrumb('Opened settings');
      await post(new Error('test'));
      await postFeedback('Bug');
      expect(await attached(clientPost)).toEqual(['Opened settings']);
      expect(await attached(clientPostFeedback)).toEqual(['Opened settings']);
      expect(mockModule.readReplay).not.toHaveBeenCalled();
    });

    it('attaches both the replay and the breadcrumbs when both are on', async () => {
      mockModule.readReplay.mockResolvedValueOnce(
        new Uint8Array(readFileSync(join(__dirname, 'fixtures/native-writer.bsr')))
      );
      await init('test-db', 'MyApp', '1.0.0', { breadcrumbs: true, replay: true });
      addBreadcrumb('Opened settings');
      await post(new Error('test'));
      expect(clientPost.mock.calls[0][1].attachments.map((a: { filename: string }) => a.filename)).toEqual([
        'replay.bsr',
        'breadcrumbs.bsb',
      ]);
    });

    it('records changes between foreground and background only', async () => {
      await init('test-db', 'MyApp', '1.0.0', { breadcrumbs: true });
      await init('test-db', 'MyApp', '1.0.0', { breadcrumbs: true });
      Object.assign(mockBugSplatInstance, { post: clientPost });
      await init('test-db', 'MyApp', '1.0.0', { breadcrumbs: true });
      expect(mockAppStateListeners).toHaveLength(1);
      for (const state of ['inactive', 'active', 'inactive', 'background', 'active']) {
        mockAppStateListeners[0]!(state);
      }
      await post(new Error('test'));
      expect(await attached(clientPost)).toEqual(['App in the background', 'App in the foreground']);
    });
  });

  describe('crash', () => {
    it('calls native crash', () => {
      crash();
      expect(mockModule.crash).toHaveBeenCalled();
    });
  });

  describe('hang', () => {
    it('calls native hang', () => {
      hang();
      expect(mockModule.hang).toHaveBeenCalled();
    });
  });
});
