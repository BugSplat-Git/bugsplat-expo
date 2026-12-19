/**
 * Automatic reporting of uncaught JS errors and unhandled promise rejections.
 *
 * Each installer runs at most once per JS runtime. Later `init()` calls only
 * change whether the installed handlers report anything (see
 * {@link setGlobalHandlersEnabled}); the handlers themselves stay in place so
 * the chain of global handlers is never rebuilt or duplicated.
 */

/** Posts an error to BugSplat. Must not throw; any rejection is ignored. */
export type ReportFn = (error: Error) => Promise<unknown>;

/**
 * How long a fatal error waits for its report to be posted before the
 * previous global handler runs. In release builds that handler terminates the
 * app, so without the wait the report would never leave the device.
 */
export const FATAL_REPORT_TIMEOUT_MS = 3000;

type GlobalHandler = (error: unknown, isFatal?: boolean) => void;

interface ErrorUtilsLike {
  getGlobalHandler(): GlobalHandler | undefined;
  setGlobalHandler(handler: GlobalHandler): void;
}

interface RejectionTrackingOptions {
  allRejections: boolean;
  onUnhandled: (id: number, rejection: unknown) => void;
  onHandled: (id: number) => void;
}

interface HermesInternalLike {
  hasPromise?: () => boolean;
  enablePromiseRejectionTracker?: (options: RejectionTrackingOptions) => void;
}

let enabled = true;
let reporting = false;
let nativeInstalled = false;
let webInstalled = false;

export function setGlobalHandlersEnabled(value: boolean): void {
  enabled = value;
}

export function toError(value: unknown, prefix?: string): Error {
  if (value instanceof Error) {
    return value;
  }
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return new Error(prefix ? `${prefix}: ${text}` : text);
}

/**
 * Starts a report and returns its promise, or `undefined` when reporting is
 * disabled, re-entered, or fails synchronously. Never throws.
 */
function safeReport(report: ReportFn, value: unknown, prefix?: string): Promise<unknown> | undefined {
  if (!enabled || reporting) {
    return undefined;
  }
  reporting = true;
  try {
    return report(toError(value, prefix)).catch(() => undefined);
  } catch {
    return undefined;
  } finally {
    reporting = false;
  }
}

function isDev(): boolean {
  return (globalThis as { __DEV__?: boolean }).__DEV__ === true;
}

/**
 * Installs an `ErrorUtils` global handler and, on Hermes, a promise rejection
 * tracker. Returns false if it was already installed.
 */
export function installNativeGlobalHandlers(report: ReportFn): boolean {
  if (nativeInstalled) {
    return false;
  }
  nativeInstalled = true;

  const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  let previous: GlobalHandler | undefined;
  if (errorUtils && typeof errorUtils.setGlobalHandler === 'function') {
    previous = errorUtils.getGlobalHandler?.();
    errorUtils.setGlobalHandler((error: unknown, isFatal?: boolean) => {
      let forwarded = false;
      const forward = () => {
        if (forwarded) return;
        forwarded = true;
        previous?.(error, isFatal);
      };

      const pending = safeReport(report, error);
      if (!pending || !isFatal) {
        forward();
        return;
      }
      const timer = setTimeout(forward, FATAL_REPORT_TIMEOUT_MS);
      pending.then(() => {
        clearTimeout(timer);
        forward();
      });
    });
  }

  const hermes = (globalThis as { HermesInternal?: HermesInternalLike }).HermesInternal;
  if (hermes?.hasPromise?.() && typeof hermes.enablePromiseRejectionTracker === 'function') {
    // React Native enables its own tracker only in development, where it
    // shows the rejection in LogBox through the default global handler.
    // Enabling ours replaces it, so in development hand the rejection to that
    // handler as a non-fatal error to keep the LogBox entry.
    const dev = isDev();
    hermes.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled: (_id, rejection) => {
        safeReport(report, rejection, 'Unhandled promise rejection');
        if (dev && previous) {
          try {
            previous(toError(rejection, 'Uncaught (in promise)'), false);
          } catch {
            // LogBox reporting is best effort.
          }
        }
      },
      onHandled: () => {},
    });
  }

  return true;
}

interface WindowLike {
  addEventListener(type: string, listener: (event: any) => void): void;
}

/**
 * Adds `error` and `unhandledrejection` listeners to `window`. Returns false
 * if they were already added or there is no `window` (server rendering).
 */
export function installWebGlobalHandlers(report: ReportFn): boolean {
  const win = (globalThis as { window?: WindowLike }).window;
  if (webInstalled || !win || typeof win.addEventListener !== 'function') {
    return false;
  }
  webInstalled = true;

  win.addEventListener('error', (event: { error?: unknown; message?: string }) => {
    // Cross-origin scripts produce "Script error." with no error object and
    // nothing useful to report.
    if (event.error == null && (!event.message || event.message === 'Script error.')) {
      return;
    }
    safeReport(report, event.error ?? event.message);
  });

  win.addEventListener('unhandledrejection', (event: { reason?: unknown }) => {
    safeReport(report, event.reason, 'Unhandled promise rejection');
  });

  return true;
}
