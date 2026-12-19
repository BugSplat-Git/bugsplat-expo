import 'expo-blob';
import { File as ExpoFile } from 'expo-file-system';
import { fetch as expoFetch } from 'expo/fetch';
import { AppState } from 'react-native';
import {
  type BugSplat,
  init as initReact,
} from '@bugsplat/react';
import type {
  BugSplatAttachment,
  BugSplatCrashReportEvent,
  BugSplatCrashReportListener,
  BugSplatFeedbackOptions,
  BugSplatFeedbackResult,
  BugSplatInitOptions,
  BugSplatPostOptions,
  BugSplatPostResult,
  BugSplatSubscription,
} from './BugsplatExpo.types';
import BugsplatExpoModule from './BugsplatExpoModule';
import { startBreadcrumbs, stopBreadcrumbs } from './breadcrumbs';
import { startBreadcrumbSources, stopBreadcrumbSources } from './breadcrumbSources';
import { describeEnvironment } from './environment';
import { installNativeGlobalHandlers, setGlobalHandlersEnabled } from './globalHandlers';
import { toNativePath, toNativePaths } from './paths';
import { attachRecordings } from './recordings';
import { compactReplay, resolveReplay, warnReplayUnavailable } from './replay';

export { addBreadcrumb } from './breadcrumbs';

const { version: SDK_VERSION } = require('../package.json') as { version: string };

export const nativeAvailable = BugsplatExpoModule != null;

let jsClient: BugSplat | null = null;
const jsAttributes: Record<string, string> = {};

// bugsplat 9.3.4 added `setDefaultEnvironment`; older versions send no environment.
type EnvironmentClient = { setDefaultEnvironment?: (environment: string) => void };

function applyDefaults(client: BugSplat, options?: BugSplatInitOptions): void {
  // bugsplat detects no environment in React Native, so describe it from here.
  (client as BugSplat & EnvironmentClient).setDefaultEnvironment?.(describeEnvironment());
  if (options?.appKey) client.setDefaultAppKey(options.appKey);
  if (options?.userName) client.setDefaultUser(options.userName);
  if (options?.userEmail) client.setDefaultEmail(options.userEmail);
  if (options?.description) client.setDefaultDescription(options.description);
  if (options?.attributes) {
    Object.assign(jsAttributes, options.attributes);
  }
  if (Object.keys(jsAttributes).length > 0) {
    client.setDefaultAttributes(jsAttributes);
  }
}

type FormDataBytesPart = {
  name: string;
  type: string;
  bytes: () => Promise<Uint8Array>;
};

/**
 * Converts an attachment into the part shape expo/fetch's multipart encoder
 * reads: `bytes()` for the body, `name` for the `filename=` and `type` for the
 * part's content type. A global `Blob` is already encoded correctly and passes
 * through unchanged.
 */
function toExpoFetchAttachment(attachment: BugSplatAttachment): BugSplatAttachment {
  const { filename, data } = attachment;
  if (data instanceof Blob) {
    return attachment;
  }

  let part: FormDataBytesPart;
  if (data instanceof Uint8Array) {
    part = { name: filename, type: 'application/octet-stream', bytes: async () => data };
  } else if ('uri' in data) {
    part = {
      name: filename,
      type: data.type ?? 'application/octet-stream',
      bytes: () => new ExpoFile(data.uri).bytes(),
    };
  } else {
    const blobLike = data as { type?: string; bytes: () => Promise<Uint8Array> };
    part = {
      name: filename,
      type: blobLike.type || 'application/octet-stream',
      bytes: () => blobLike.bytes(),
    };
  }
  return { filename, data: part as unknown as BugSplatAttachment['data'] };
}

function withExpoFetchAttachments<T extends BugSplatPostOptions | undefined>(options: T): T {
  if (!options?.attachments) {
    return options;
  }
  return { ...options, attachments: options.attachments.map(toExpoFetchAttachment) };
}

function watchForeground(listener: (foreground: boolean) => void): () => void {
  let foreground = AppState.currentState !== 'background';
  const subscription = AppState.addEventListener('change', (state) => {
    // iOS goes through `inactive` on the way, and for things like Control Center.
    const next = state === 'active' ? true : state === 'background' ? false : foreground;
    if (next !== foreground) {
      foreground = next;
      listener(next);
    }
  });
  return () => subscription.remove();
}

async function readReplay(): Promise<Uint8Array | null> {
  try {
    const recording = await BugsplatExpoModule!.readReplay();
    return recording && compactReplay(recording);
  } catch (e) {
    console.warn('[@bugsplat/expo] Could not read the replay; reporting without it.', e);
    return null;
  }
}

/**
 * Initialize BugSplat crash reporting.
 * When native modules are available (dev client / production build), configures
 * the native SDK. When unavailable (e.g. Expo Go), falls back to JS-based
 * error reporting — JS errors are still captured and posted over HTTP.
 *
 * A JS client is always initialized so that HTTP-only APIs like
 * {@link postFeedback} work regardless of platform.
 *
 * Unless `options.enableGlobalErrorHandlers` is `false`, uncaught JS errors
 * and unhandled promise rejections are posted automatically.
 */
export async function init(
  database: string,
  application: string,
  version: string,
  options?: BugSplatInitOptions
): Promise<void> {
  const replay = resolveReplay(options?.replay);
  const breadcrumbs = options?.breadcrumbs === true ? {} : options?.breadcrumbs || null;
  if (breadcrumbs) {
    // Before native init, which takes a moment, so nothing in between is missed.
    startBreadcrumbSources(breadcrumbs, watchForeground);
  } else {
    stopBreadcrumbSources();
    stopBreadcrumbs();
  }

  if (nativeAvailable) {
    const { replay: _replay, breadcrumbs: _breadcrumbs, ...rest } = options ?? {};
    const nativeOptions = options && {
      ...rest,
      ...(options.attachments && { attachments: toNativePaths(options.attachments) }),
      // Left out when off: Android can't convert an undefined value.
      ...(replay && { replay: { ...replay, sdkVersion: SDK_VERSION } }),
      ...(breadcrumbs && { breadcrumbs: true }),
    };
    await BugsplatExpoModule!.init(database, application, version, nativeOptions as Record<string, unknown>);
  } else {
    console.warn(
      '[@bugsplat/expo] Native crash reporting is unavailable (e.g. running in Expo Go). ' +
      'JS error reporting will use HTTP fallback. ' +
      'Use a development build to enable full native crash reporting.'
    );
    if (replay) {
      warnReplayUnavailable('without native modules (e.g. in Expo Go). Use a development build');
    }
  }

  if (breadcrumbs) {
    startBreadcrumbs(breadcrumbs, SDK_VERSION, BugsplatExpoModule ?? undefined);
  }

  initReact({ database, application, version })((client) => {
    // @ts-expect-error -- accessing private _fetch to inject expo/fetch
    client._fetch = expoFetch;
    jsClient = client;
    applyDefaults(client, options);
    if (breadcrumbs || (replay && nativeAvailable)) {
      attachRecordings(
        client,
        (filename, data) => toExpoFetchAttachment({ filename, data }),
        replay && nativeAvailable ? readReplay : undefined
      );
    }
  });

  const enableGlobalHandlers = options?.enableGlobalErrorHandlers !== false;
  setGlobalHandlersEnabled(enableGlobalHandlers);
  if (enableGlobalHandlers) {
    installNativeGlobalHandlers((error) => post(error));
  }
}

/**
 * Manually post an error to BugSplat.
 * Always uses the JS client's HTTP transport — the native bridge handles
 * native crashes (Crashpad / PLCrashReporter), not JS-caught errors.
 */
export async function post(
  error: Error | string,
  options?: BugSplatPostOptions
): Promise<BugSplatPostResult> {
  if (!jsClient) {
    return { success: false, error: 'BugSplat has not been initialized. Call init() first.' };
  }

  const err = error instanceof Error ? error : new Error(error);
  try {
    const result = await jsClient.post(err, withExpoFetchAttachments(options));
    if (result.error) {
      return { success: false, error: result.error.message };
    }
    return { success: true, crashId: result.response?.crash_id, url: result.response?.url };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Submit user feedback to BugSplat.
 * Feedback is delivered over HTTP, so this works identically in native builds,
 * Expo Go, and on web.
 *
 * @param group Group to file the feedback under, such as "Bug", "Friction", "Configuration" or
 *   "Idea" (required). Put the specifics of one report in `options.description`.
 * @param options Optional overrides for user, email, appKey, and description
 */
export async function postFeedback(
  group: string,
  options?: BugSplatFeedbackOptions
): Promise<BugSplatFeedbackResult> {
  if (!jsClient) {
    return { success: false, error: 'BugSplat has not been initialized. Call init() first.' };
  }

  try {
    const result = await jsClient.postFeedback(group, withExpoFetchAttachments(options));
    if (result.error) {
      return { success: false, error: result.error.message };
    }
    return { success: true, crashId: result.response?.crash_id, url: result.response?.url };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Set the default user info for subsequent crash reports.
 */
export function setUser(name: string, email: string): void {
  if (nativeAvailable) {
    BugsplatExpoModule!.setUser(name, email);
  }
  if (jsClient) {
    jsClient.setDefaultUser(name);
    jsClient.setDefaultEmail(email);
  }
}

/**
 * Set a custom searchable attribute on subsequent crash reports.
 */
export function setAttribute(key: string, value: string): void {
  if (nativeAvailable) {
    BugsplatExpoModule!.setAttribute(key, value);
  }
  jsAttributes[key] = value;
  if (jsClient) {
    jsClient.setDefaultAttributes(jsAttributes);
  }
}

/**
 * Remove a custom attribute so it is no longer included in crash reports.
 */
export function removeAttribute(key: string): void {
  if (nativeAvailable) {
    BugsplatExpoModule!.removeAttribute(key);
  }
  delete jsAttributes[key];
  if (jsClient) {
    jsClient.setDefaultAttributes(jsAttributes);
  }
}

/**
 * Attach a file to subsequent native crash reports (iOS and Android).
 * Accepts an absolute path or a `file://` URI. The file is read when the
 * report is built, so it may not exist yet; missing files are skipped.
 * Can be called before or after {@link init}. No-op in Expo Go.
 */
export function addAttachment(path: string): void {
  const nativePath = toNativePath(path);
  if (nativeAvailable) {
    BugsplatExpoModule!.addAttachment(nativePath);
    return;
  }
  console.warn('[@bugsplat/expo] addAttachment() requires native modules. Use a development build.');
}

/**
 * Stop attaching a file to subsequent native crash reports. No-op in Expo Go.
 */
export function removeAttachment(path: string): void {
  const nativePath = toNativePath(path);
  if (nativeAvailable) {
    BugsplatExpoModule!.removeAttachment(nativePath);
  }
}

/**
 * Listen for uploads of native crash and hang reports recorded in an earlier
 * session. Pending reports are uploaded during {@link init}, so add the
 * listener before calling `init()` to see them.
 *
 * Events are emitted on iOS only. On Android and in Expo Go the listener is
 * never called.
 */
export function addCrashReportListener(listener: BugSplatCrashReportListener): BugSplatSubscription {
  if (!nativeAvailable || typeof BugsplatExpoModule!.addListener !== 'function') {
    return { remove: () => {} };
  }
  return BugsplatExpoModule!.addListener('onCrashReport', (event) => {
    listener(event as BugSplatCrashReportEvent);
  });
}

/**
 * Experimental. Stop taking replay screenshots, for example before a screen that shows passwords,
 * account or payment details opens. Screenshots taken before the pause are kept. Can be called
 * before {@link init}. No-op when replay is off and in Expo Go.
 */
export function pauseReplay(): void {
  if (nativeAvailable) {
    BugsplatExpoModule!.pauseReplay();
  }
}

/**
 * Experimental. Take replay screenshots again after {@link pauseReplay}, the first one a full
 * interval from now. No-op when replay is off and in Expo Go.
 */
export function resumeReplay(): void {
  if (nativeAvailable) {
    BugsplatExpoModule!.resumeReplay();
  }
}

/**
 * Trigger a test crash. Useful for verifying BugSplat integration.
 * Requires a development build with native modules — no-op in Expo Go.
 */
export function crash(): void {
  if (nativeAvailable) {
    BugsplatExpoModule!.crash();
    return;
  }
  console.warn('[@bugsplat/expo] crash() requires native modules. Use a development build to test native crashes.');
}

/**
 * Freeze the main UI thread in a native loop. On Android this produces a real
 * ANR with symbolicated native frames (~5s of unresponsive input fires the
 * detector). On iOS the main thread blocks indefinitely — when the Apple SDK's
 * hang tracker is enabled, a fatal-hang report is persisted; otherwise the user
 * can force-quit to capture the hang. Requires a development build — no-op in
 * Expo Go.
 */
export function hang(): void {
  if (nativeAvailable) {
    BugsplatExpoModule!.hang();
    return;
  }
  console.warn('[@bugsplat/expo] hang() requires native modules. Use a development build to test native hangs.');
}
