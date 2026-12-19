jest.mock('expo-blob', () => {});

const mockFileBytes = jest.fn();
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation((uri: string) => ({ bytes: () => mockFileBytes(uri) })),
}));

const mockExpoFetch = jest.fn();
jest.mock('expo/fetch', () => ({
  fetch: mockExpoFetch,
}));

jest.mock('../BugsplatExpoModule', () => ({
  __esModule: true,
  default: null,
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
    OS: 'android',
    constants: {
      Release: '14',
      Version: 34,
      Manufacturer: 'Google',
      Model: 'Pixel 8',
      reactNativeVersion: { major: 0, minor: 88, patch: 0, prerelease: null },
    },
  },
}));

const mockBugSplatInstance = {
  post: jest.fn().mockResolvedValue({}),
  postFeedback: jest.fn().mockResolvedValue({
    error: null,
    response: { crash_id: 99, status: 'success', message: 'ok', current_server_time: 0 },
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
  addCrashReportListener,
  pauseReplay,
  resumeReplay,
  crash,
  hang,
} from '../BugsplatExpo';

describe('BugsplatExpo (Expo Go / JS fallback)', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    warnSpy = jest.spyOn(console, 'warn').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  describe('replay', () => {
    it('does nothing but warn once', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation();
      await init('test-db', 'MyApp', '1.0.0', { replay: true });
      await init('test-db', 'MyApp', '1.0.0', { replay: true });
      expect(
        warn.mock.calls.filter(([message]) => message.includes('Replay is not available without native modules'))
      ).toHaveLength(1);
      expect(() => {
        pauseReplay();
        resumeReplay();
      }).not.toThrow();
      await post(new Error('test'));
      expect(mockBugSplatInstance.post.mock.calls[0][1]).toBeUndefined();
      warn.mockRestore();
    });
  });

  describe('init', () => {
    it('logs a warning about native unavailability', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Native crash reporting is unavailable')
      );
    });

    it('injects expo/fetch into the JS client', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect((mockBugSplatInstance as any)._fetch).toBe(mockExpoFetch);
    });

    it('initializes a JS client via @bugsplat/react', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect(mockInitReact).toHaveBeenCalledWith({
        database: 'test-db',
        application: 'MyApp',
        version: '1.0.0',
      });
    });

    it('sets the React Native version, OS and device as the JS client\'s environment', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      expect(mockBugSplatInstance.setDefaultEnvironment).toHaveBeenCalledWith(
        'React Native 0.88.0 Android 14 (API 34); Google Pixel 8'
      );
    });

    it('configures JS client with options', async () => {
      await init('test-db', 'MyApp', '1.0.0', {
        appKey: 'key123',
        userName: 'Alice',
        userEmail: 'alice@example.com',
        description: 'test desc',
      });
      expect(mockBugSplatInstance.setDefaultAppKey).toHaveBeenCalledWith('key123');
      expect(mockBugSplatInstance.setDefaultUser).toHaveBeenCalledWith('Alice');
      expect(mockBugSplatInstance.setDefaultEmail).toHaveBeenCalledWith('alice@example.com');
      expect(mockBugSplatInstance.setDefaultDescription).toHaveBeenCalledWith('test desc');
    });

    it('applies attributes from options during init', async () => {
      await init('test-db', 'MyApp', '1.0.0', {
        attributes: { env: 'production', region: 'us-east' },
      });
      expect(mockBugSplatInstance.setDefaultAttributes).toHaveBeenCalledWith(
        expect.objectContaining({ env: 'production', region: 'us-east' })
      );
    });

    it('applies pre-init setAttribute calls during init', async () => {
      setAttribute('early', 'value');
      await init('test-db', 'MyApp', '1.0.0');
      expect(mockBugSplatInstance.setDefaultAttributes).toHaveBeenCalledWith(
        expect.objectContaining({ early: 'value' })
      );
    });
  });

  describe('post', () => {
    it('returns failure if init was not called', async () => {
      jest.resetModules();
      const { post: isolatedPost } = await import('../BugsplatExpo');
      const result = await isolatedPost(new Error('test'));
      expect(result).toEqual({ success: false, error: expect.any(String) });
    });

    it('posts error via JS client after init', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const error = new Error('test error');
      const result = await post(error);
      expect(result).toEqual({ success: true });
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(error, undefined);
    });

    it('forwards attachments to JS client post as expo/fetch bytes parts', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      await post(new Error('x'), {
        attachments: [{ filename: 'componentStack.txt', data: new Uint8Array([1, 2, 3]) }],
      });
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.any(Error),
        expect.objectContaining({
          attachments: [
            {
              filename: 'componentStack.txt',
              data: expect.objectContaining({ name: 'componentStack.txt', bytes: expect.any(Function) }),
            },
          ],
        })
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

    it('posts string error by wrapping in Error', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      await post('string error');
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'string error' }),
        undefined
      );
    });

    it('passes options to JS client post', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      await post('test', { appKey: 'k', user: 'u', email: 'e', description: 'd' });
      expect(mockBugSplatInstance.post).toHaveBeenCalledWith(
        expect.any(Error),
        { appKey: 'k', user: 'u', email: 'e', description: 'd' }
      );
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
    it('sets user on JS client after init', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      setUser('Bob', 'bob@example.com');
      expect(mockBugSplatInstance.setDefaultUser).toHaveBeenCalledWith('Bob');
      expect(mockBugSplatInstance.setDefaultEmail).toHaveBeenCalledWith('bob@example.com');
    });
  });

  describe('setAttribute', () => {
    it('sets attributes on JS client after init', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      setAttribute('env', 'staging');
      expect(mockBugSplatInstance.setDefaultAttributes).toHaveBeenCalledWith(
        expect.objectContaining({ env: 'staging' })
      );
    });

    it('accumulates multiple attributes', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      setAttribute('env', 'staging');
      setAttribute('build', '42');
      expect(mockBugSplatInstance.setDefaultAttributes).toHaveBeenLastCalledWith(
        expect.objectContaining({ env: 'staging', build: '42' })
      );
    });
  });

  describe('removeAttribute', () => {
    it('removes attribute from JS client after init', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      setAttribute('env', 'staging');
      removeAttribute('env');
      expect(mockBugSplatInstance.setDefaultAttributes).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ env: 'staging' })
      );
    });
  });

  describe('crash', () => {
    it('logs a warning instead of crashing', () => {
      crash();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('crash() requires native modules')
      );
    });
  });

  describe('hang', () => {
    it('logs a warning instead of hanging when native is unavailable', () => {
      hang();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('hang() requires native modules')
      );
    });
  });

  describe('postFeedback', () => {
    it('fails cleanly if init was not called', async () => {
      jest.resetModules();
      const { postFeedback: isolated } = await import('../BugsplatExpo');
      const result = await isolated('title');
      expect(result).toEqual({ success: false, error: expect.any(String) });
    });

    it('posts feedback via the JS client after init', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const result = await postFeedback('Login button broken', {
        description: 'Nothing happens when I tap it',
      });
      expect(result).toEqual({ success: true, crashId: 99 });
      expect(mockBugSplatInstance.postFeedback).toHaveBeenCalledWith(
        'Login button broken',
        { description: 'Nothing happens when I tap it' }
      );
    });

    it('forwards attachments and attributes to JS client postFeedback', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      const attachments = [{ filename: 'log.txt', data: new Uint8Array([1]) }];
      const attributes = { route: 'settings' };
      await postFeedback('subject', { attachments, attributes });
      expect(mockBugSplatInstance.postFeedback).toHaveBeenCalledWith(
        'subject',
        expect.objectContaining({
          attachments: [
            {
              filename: 'log.txt',
              data: expect.objectContaining({ name: 'log.txt', bytes: expect.any(Function) }),
            },
          ],
          attributes,
        })
      );
    });

    it('returns failure when JS client rejects', async () => {
      await init('test-db', 'MyApp', '1.0.0');
      mockBugSplatInstance.postFeedback.mockRejectedValueOnce(new Error('network error'));
      const result = await postFeedback('subject');
      expect(result).toEqual({ success: false, error: 'network error' });
    });
  });

  describe('global error handlers', () => {
    it('installs the ErrorUtils handler in the JS fallback too', async () => {
      const previous = jest.fn();
      let handler: ((error: unknown, isFatal?: boolean) => void) | undefined;
      (globalThis as any).ErrorUtils = {
        getGlobalHandler: () => previous,
        setGlobalHandler: (h: typeof handler) => { handler = h; },
      };
      try {
        await jest.isolateModulesAsync(async () => {
          const mod = await import('../BugsplatExpo');
          await mod.init('test-db', 'MyApp', '1.0.0');
        });
        const error = new Error('uncaught in Expo Go');
        handler!(error, false);
        await new Promise((resolve) => setImmediate(resolve));
        expect(mockBugSplatInstance.post).toHaveBeenCalledWith(error, undefined);
        expect(previous).toHaveBeenCalledWith(error, false);
      } finally {
        delete (globalThis as any).ErrorUtils;
      }
    });
  });

  describe('native-only APIs', () => {
    it('addAttachment warns and does nothing', () => {
      addAttachment('/data/log.txt');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('requires native modules'));
    });

    it('addCrashReportListener returns a no-op subscription', () => {
      const listener = jest.fn();
      const sub = addCrashReportListener(listener);
      expect(() => sub.remove()).not.toThrow();
      expect(listener).not.toHaveBeenCalled();
    });
  });
});
