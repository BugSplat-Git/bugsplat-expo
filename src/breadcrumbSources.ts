import type { BugSplatBreadcrumbLevel, BugSplatBreadcrumbsOptions } from './BugsplatExpo.types';
import { addBreadcrumb, levelRank } from './breadcrumbs';
import { installNetworkBreadcrumbs } from './networkBreadcrumbs';

/** Calls the listener when the app goes to the foreground or the background. */
export type WatchForeground = (listener: (foreground: boolean) => void) => () => void;

const CONSOLE_METHODS = [
  ['debug', 'debug'],
  ['log', 'info'],
  ['info', 'info'],
  ['warn', 'warning'],
  ['error', 'error'],
] as const satisfies readonly (readonly [string, BugSplatBreadcrumbLevel])[];

/** Lines that this SDK and the `bugsplat` package log themselves. */
const SDK_LINE = /^(\[@bugsplat\/expo\]|BugSplat (Error|Url|POST|Feedback))/;

function describe(value: unknown): string {
  if (value instanceof Error) {
    return String(value);
  }
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value) ?? String(value);
    } catch {
      return Object.prototype.toString.call(value);
    }
  }
  return String(value);
}

/** The text of a console call, with `%s` and the like filled in. */
export function formatConsole(args: unknown[]): string {
  const rest = [...args];
  let text = '';
  if (typeof rest[0] === 'string') {
    text = String(rest.shift()).replace(/%[sdifjoOc%]/g, (token) => {
      if (token === '%%') return '%';
      if (rest.length === 0) return token;
      const value = rest.shift();
      return token === '%c' ? '' : describe(value);
    });
  }
  return [...(text ? [text] : []), ...rest.map(describe)].join(' ');
}

function installConsoleBreadcrumbs(lowest: BugSplatBreadcrumbLevel): () => void {
  const restore = CONSOLE_METHODS.filter(([, level]) => levelRank(level) >= levelRank(lowest)).map(
    ([method, level]) => {
      const original = console[method];
      let active = true;
      const wrapped = (...args: unknown[]): void => {
        original.apply(console, args);
        if (!active || (typeof args[0] === 'string' && SDK_LINE.test(args[0]))) {
          return;
        }
        try {
          addBreadcrumb(formatConsole(args), { category: 'log', level });
        } catch {
          // Converting an argument to text threw. The app's call must not.
        }
      };
      console[method] = wrapped;
      return () => {
        active = false;
        if (console[method] === wrapped) {
          console[method] = original;
        }
      };
    }
  );
  return () => restore.forEach((undo) => undo());
}

let uninstall: (() => void) | null = null;

/** Starts the automatic breadcrumbs, replacing the ones an earlier `init()` started. */
export function startBreadcrumbSources(
  { automatic, logLevel }: BugSplatBreadcrumbsOptions,
  watchForeground: WatchForeground
): void {
  stopBreadcrumbSources();
  const undo: (() => void)[] = [];
  if (automatic?.lifecycle !== false) {
    undo.push(
      watchForeground((foreground) => {
        addBreadcrumb(foreground ? 'App in the foreground' : 'App in the background', {
          category: 'lifecycle',
        });
      })
    );
  }
  if (automatic?.network !== false) {
    undo.push(installNetworkBreadcrumbs(globalThis));
  }
  if (automatic?.console !== false) {
    undo.push(installConsoleBreadcrumbs(logLevel ?? 'warning'));
  }
  uninstall = () => undo.forEach((stop) => stop());
}

/** Puts back what {@link startBreadcrumbSources} replaced, unless something replaced it since. */
export function stopBreadcrumbSources(): void {
  uninstall?.();
  uninstall = null;
}
