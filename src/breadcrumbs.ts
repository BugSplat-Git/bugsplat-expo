import type {
  BugSplatBreadcrumb,
  BugSplatBreadcrumbData,
  BugSplatBreadcrumbLevel,
  BugSplatBreadcrumbOptions,
  BugSplatBreadcrumbsOptions,
} from './BugsplatExpo.types';
import { BreadcrumbRing } from './breadcrumbRing';

/** The name BugSplat looks for among a report's files. */
export const BREADCRUMBS_FILE = 'breadcrumbs.bsb';

// What every BugSplat SDK keeps: the latest 256 entries of up to 2,008 bytes of text each.
const SLOT_COUNT = 256;
const SLOT_SIZE = 2048;

const LEVELS: readonly BugSplatBreadcrumbLevel[] = ['debug', 'info', 'warning', 'error', 'fatal'];

export const levelRank = (level: BugSplatBreadcrumbLevel): number => LEVELS.indexOf(level);

/** The file native crash reports read. Left out where there are no native reports. */
export interface BreadcrumbStorage {
  readBreadcrumbs(): Uint8Array | null;
  writeBreadcrumbs(offset: number, bytes: Uint8Array): void;
}

interface Started {
  ring: BreadcrumbRing;
  storage?: BreadcrumbStorage;
  beforeAdd?: BugSplatBreadcrumbsOptions['beforeAdd'];
}

let started: Started | null = null;
let disabled = false;
let adding = false;
let warned = false;
/** Entries added before `init()` has decided whether to keep them. */
let pending: BugSplatBreadcrumb[] = [];

function plainData(value: unknown): BugSplatBreadcrumbData | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const kept = Object.entries(value).filter(
    ([, item]) =>
      typeof item === 'string' || typeof item === 'boolean' || Number.isFinite(item)
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/**
 * Experimental. Leave a breadcrumb: a short message that shows in the next report what happened
 * before the crash. Does nothing while breadcrumbs are off, which is the default. Entries added
 * before `init()` are kept if it turns breadcrumbs on.
 */
export function addBreadcrumb(message: string, options?: BugSplatBreadcrumbOptions): void {
  // What `beforeAdd` itself adds or logs is not recorded.
  if (disabled || adding) {
    return;
  }
  const breadcrumb: BugSplatBreadcrumb = {
    timeMs: Date.now(),
    level: options?.level ?? 'info',
    category: options?.category || 'default',
    message,
    data: plainData(options?.data),
  };
  if (started) {
    commit(started, breadcrumb);
    return;
  }
  pending.push(breadcrumb);
  if (pending.length > SLOT_COUNT) {
    pending.shift();
  }
}

function commit({ ring, storage, beforeAdd }: Started, breadcrumb: BugSplatBreadcrumb): void {
  // Read now, because `beforeAdd` can change the breadcrumb.
  const { timeMs } = breadcrumb;
  adding = true;
  try {
    const result = beforeAdd ? beforeAdd(breadcrumb) : breadcrumb;
    if (result === null) {
      return;
    }
    const { level, category, message, data } = result ?? breadcrumb;
    const kept = plainData(data);
    const rank = levelRank(level);
    const isFirst = ring.written === 0;
    const changed = ring.add({
      timeMs,
      level: rank < 0 ? levelRank('info') : rank,
      category: String(category),
      message: String(message),
      data: kept ? JSON.stringify(kept) : '',
    });
    if (isFirst) {
      storage?.writeBreadcrumbs(0, ring.bytes);
    } else {
      changed.forEach(([start, end]) => storage?.writeBreadcrumbs(start, ring.bytes.slice(start, end)));
    }
  } catch (e) {
    if (!warned) {
      warned = true;
      console.warn('[@bugsplat/expo] A breadcrumb was dropped because of an error.', e);
    }
  } finally {
    adding = false;
  }
}

/** Starts keeping breadcrumbs, beginning with the ones added so far. Safe to call again. */
export function startBreadcrumbs(
  options: BugSplatBreadcrumbsOptions,
  sdkVersion: string,
  storage?: BreadcrumbStorage
): void {
  let ring = started?.ring;
  if (!ring) {
    // After a JavaScript reload, the file already has this run's entries.
    const existing = storage?.readBreadcrumbs();
    ring =
      (existing && BreadcrumbRing.restore(existing, SLOT_COUNT, SLOT_SIZE)) ??
      BreadcrumbRing.create({
        slotCount: SLOT_COUNT,
        slotSize: SLOT_SIZE,
        sdk: 'expo',
        sdkVersion,
        startMs: Date.now(),
      });
  }
  started = { ring, storage, beforeAdd: options.beforeAdd };
  disabled = false;
  const earlier = pending;
  pending = [];
  for (const breadcrumb of earlier) {
    commit(started, breadcrumb);
  }
}

/** Breadcrumbs are off: forgets them, and ignores new ones. */
export function stopBreadcrumbs(): void {
  started = null;
  disabled = true;
  pending = [];
}

/** `breadcrumbs.bsb` for a report posted from JavaScript, or null when there are no entries. */
export function readBreadcrumbs(): Uint8Array | null {
  return started?.ring.compact() ?? null;
}
