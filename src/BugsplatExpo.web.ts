import type { BugSplat } from '@bugsplat/react';
import { init as initReact } from '@bugsplat/react';

import type {
  BugSplatCrashReportListener,
  BugSplatFeedbackOptions,
  BugSplatFeedbackResult,
  BugSplatInitOptions,
  BugSplatPostOptions,
  BugSplatPostResult,
  BugSplatSubscription,
} from './BugsplatExpo.types';
import { startBreadcrumbs, stopBreadcrumbs } from './breadcrumbs';
import { startBreadcrumbSources, stopBreadcrumbSources } from './breadcrumbSources';
import { installWebGlobalHandlers, setGlobalHandlersEnabled } from './globalHandlers';
import { attachRecordings } from './recordings';
import { warnReplayUnavailable } from './replay';

export { addBreadcrumb } from './breadcrumbs';

const { version: SDK_VERSION } = require('../package.json') as { version: string };

let instance: BugSplat | null = null;

// bugsplat-js's setDefaultAttributes replaces the whole map, so the merged
// attributes live here and are pushed to the client after every change.
const attributes: Record<string, string> = {};

function pushAttributes(): void {
  instance?.setDefaultAttributes({ ...attributes });
}

function watchForeground(listener: (foreground: boolean) => void): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  const onChange = () => listener(document.visibilityState === 'visible');
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

function getInstance(): BugSplat {
  if (!instance) {
    throw new Error(
      'BugSplat has not been initialized. Call init() first.'
    );
  }
  return instance;
}

/**
 * Initialize BugSplat error reporting for web.
 * Creates a BugSplat instance and, unless `options.enableGlobalErrorHandlers`
 * is `false`, adds `error` and `unhandledrejection` listeners to `window` that
 * post uncaught errors and unhandled promise rejections.
 */
export async function init(
  database: string,
  application: string,
  version: string,
  options?: BugSplatInitOptions
): Promise<void> {
  if (options?.replay) {
    warnReplayUnavailable('on web: a page can\'t take screenshots of itself');
  }

  const breadcrumbs = options?.breadcrumbs === true ? {} : options?.breadcrumbs;
  // The client keeps the `fetch` it finds here, so its own uploads leave no breadcrumbs.
  stopBreadcrumbSources();
  initReact({ database, application, version })((client) => {
    instance = client;
    if (breadcrumbs) {
      attachRecordings(client, (filename, data) => ({ filename, data }));
    }

    if (options?.appKey) {
      client.setDefaultAppKey(options.appKey);
    }
    if (options?.userName) {
      client.setDefaultUser(options.userName);
    }
    if (options?.userEmail) {
      client.setDefaultEmail(options.userEmail);
    }
    if (options?.description) {
      client.setDefaultDescription(options.description);
    }
    if (options?.attributes) {
      Object.assign(attributes, options.attributes);
    }
    pushAttributes();
  });

  if (breadcrumbs) {
    startBreadcrumbs(breadcrumbs, SDK_VERSION);
    startBreadcrumbSources(breadcrumbs, watchForeground);
  } else {
    stopBreadcrumbs();
  }

  const enableGlobalHandlers = options?.enableGlobalErrorHandlers !== false;
  setGlobalHandlersEnabled(enableGlobalHandlers);
  if (enableGlobalHandlers) {
    installWebGlobalHandlers((error) => post(error));
  }
}

/**
 * Manually post an error to BugSplat.
 */
export async function post(
  error: Error | string,
  options?: BugSplatPostOptions
): Promise<BugSplatPostResult> {
  const bs = getInstance();
  const err = error instanceof Error ? error : new Error(error);

  try {
    const result = await bs.post(err, options);

    if (result.error) {
      return { success: false, error: result.error.message };
    }
    return { success: true, crashId: result.response?.crash_id, url: result.response?.url };
  } catch (e) {
    return {
      success: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Submit user feedback to BugSplat.
 *
 * @param group Group to file the feedback under, such as "Bug", "Friction", "Configuration" or
 *   "Idea" (required). Put the specifics of one report in `options.description`.
 * @param options Optional overrides for user, email, appKey, and description
 */
export async function postFeedback(
  group: string,
  options?: BugSplatFeedbackOptions
): Promise<BugSplatFeedbackResult> {
  const bs = getInstance();
  try {
    const result = await bs.postFeedback(group, options);
    if (result.error) {
      return { success: false, error: result.error.message };
    }
    return { success: true, crashId: result.response?.crash_id, url: result.response?.url };
  } catch (e) {
    return {
      success: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Set the default user info for subsequent error reports.
 */
export function setUser(name: string, email: string): void {
  const bs = getInstance();
  bs.setDefaultUser(name);
  bs.setDefaultEmail(email);
}

/**
 * Set a custom attribute on subsequent error reports. May be called before
 * {@link init}; the value is applied when the client is created.
 */
export function setAttribute(key: string, value: string): void {
  attributes[key] = value;
  pushAttributes();
}

/**
 * Remove a custom attribute so it is no longer included in error reports.
 */
export function removeAttribute(key: string): void {
  delete attributes[key];
  pushAttributes();
}

/**
 * Native crash report attachments do not exist on web. No-op with a warning.
 * Pass `attachments` to {@link post} instead.
 */
export function addAttachment(_path: string): void {
  console.warn('[@bugsplat/expo] addAttachment() is not supported on web. Pass attachments to post() instead.');
}

/**
 * No-op on web. See {@link addAttachment}.
 */
export function removeAttachment(_path: string): void {}

/**
 * There are no native crash reports on web, so the listener is never called.
 * Returns a subscription whose `remove()` does nothing.
 */
export function addCrashReportListener(_listener: BugSplatCrashReportListener): BugSplatSubscription {
  return { remove: () => {} };
}

/**
 * Replay is not available on web. No-op.
 */
export function pauseReplay(): void {}

/**
 * Replay is not available on web. No-op.
 */
export function resumeReplay(): void {}

/**
 * Trigger a test crash by throwing an unhandled error.
 */
export function crash(): void {
  throw new Error('BugSplat test crash');
}

/**
 * Native hang detection is not available on web. No-op with a warning so
 * code paths that call `hang()` cross-platform don't break web bundles.
 */
export function hang(): void {
  console.warn('[@bugsplat/expo] hang() is not supported on web.');
}

// nativeAvailable is false on web — no native module to bridge to.
export const nativeAvailable = false;
