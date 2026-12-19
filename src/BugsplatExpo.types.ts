export type {
  BugSplatAttachment,
  BugSplatOptions,
  BugSplatOptions as BugSplatPostOptions,
  BugSplatOptions as BugSplatFeedbackOptions,
} from '@bugsplat/react';

/**
 * How replay takes screenshots. Experimental: these options and the `replay.bsr` format may
 * change in a minor release.
 */
export interface BugSplatReplayOptions {
  /** Milliseconds between screenshots. Default 1000, from 100 to 60,000. */
  intervalMs?: number;
  /**
   * Screenshots kept: the newest replace the oldest. Default 20, at most 120. Fewer when
   * `slotCapacityKB` is large, because the recording is at most 16 MiB.
   */
  frameCount?: number;
  /**
   * Space for one JPEG, in KB. Default 96, from 4 to 1024. A screenshot that doesn't fit is
   * saved again at a lower quality, and skipped if it still doesn't fit.
   */
  slotCapacityKB?: number;
  /** The longer side of a screenshot, in pixels. Default 640, from 64 to 4096. */
  maxSize?: number;
}

export type BugSplatBreadcrumbLevel = 'debug' | 'info' | 'warning' | 'error' | 'fatal';

export type BugSplatBreadcrumbData = Record<string, string | number | boolean>;

export interface BugSplatBreadcrumbOptions {
  /** A short tag such as `navigation`, `ui` or `network`. Default `default`. */
  category?: string;
  /** Default `info`. */
  level?: BugSplatBreadcrumbLevel;
  data?: BugSplatBreadcrumbData;
}

/** A breadcrumb as `beforeAdd` sees it. */
export interface BugSplatBreadcrumb {
  /** Unix milliseconds. Changing it has no effect. */
  timeMs: number;
  level: BugSplatBreadcrumbLevel;
  category: string;
  message: string;
  data?: BugSplatBreadcrumbData;
}

/**
 * What breadcrumbs keep. Experimental: these options and the `breadcrumbs.bsb` format may change
 * in a minor release.
 */
export interface BugSplatBreadcrumbsOptions {
  /** The breadcrumbs the SDK adds by itself, each on by default once breadcrumbs are on. */
  automatic?: {
    /** The app goes to the background or returns to the foreground. */
    lifecycle?: boolean;
    /** `fetch()` and `XMLHttpRequest` calls that fail or return a status of 400 or more. */
    network?: boolean;
    /** Console messages from `logLevel` up, which can contain personal data. */
    console?: boolean;
  };
  /** The lowest level of console message to keep. Default `warning`. */
  logLevel?: BugSplatBreadcrumbLevel;
  /**
   * Change a breadcrumb, or return `null` to drop it. Return nothing to keep it as it is. A
   * breadcrumb is dropped if this throws.
   */
  beforeAdd?: (breadcrumb: BugSplatBreadcrumb) => BugSplatBreadcrumb | null | undefined | void;
}

/**
 * Options for initializing BugSplat.
 */
export interface BugSplatInitOptions {
  /** Optional app key for additional metadata queryable in the BugSplat dashboard */
  appKey?: string;
  /** User name to associate with crash reports */
  userName?: string;
  /** User email to associate with crash reports */
  userEmail?: string;
  /** Whether to auto-submit crash reports without user prompt (iOS only, default: true) */
  autoSubmitCrashReport?: boolean;
  /**
   * Enable native hang detection on iOS (default: true). When enabled,
   * BugSplat-Apple's hang tracker persists a fatal-hang report once the main
   * thread stays unresponsive past `hangDetectionThreshold`, uploaded on
   * next launch.
   */
  enableHangDetection?: boolean;
  /**
   * Seconds the main thread must be unresponsive before being declared hung
   * (iOS only, default: 2.0). Choose a value above any legitimate main-thread
   * work (image decoding, JSON parsing) to avoid false positives.
   */
  hangDetectionThreshold?: number;
  /** Custom key-value attributes to include with crash reports */
  attributes?: Record<string, string>;
  /**
   * Absolute file paths (or `file://` URIs) to attach to native crash reports
   * (iOS and Android only). Each file is read when the report is built, and
   * files that do not exist at that point are skipped. The README describes
   * when that happens on each platform.
   */
  attachments?: string[];
  /** Additional description/notes for crash reports */
  description?: string;
  /**
   * Report uncaught JS errors and unhandled promise rejections automatically
   * (default: true). On iOS and Android this installs an `ErrorUtils` global
   * handler, which posts the error and then calls the handler that was
   * installed before it, and a Hermes promise rejection tracker. On web it
   * adds `error` and `unhandledrejection` listeners to `window`. Set to
   * `false` to install nothing.
   */
  enableGlobalErrorHandlers?: boolean;
  /**
   * Experimental, default `false`, iOS and Android only. Take a screenshot of the app every
   * second, keep the last 20 and attach them to crash and error reports.
   *
   * Screenshots can contain personal data: they show everything the app has on screen, including
   * what people type. Call `pauseReplay()` before a private screen opens.
   */
  replay?: boolean | BugSplatReplayOptions;
  /**
   * Experimental, default `false`. Keep the latest 256 breadcrumbs and attach them to reports: the
   * ones your app adds with `addBreadcrumb()`, and those the SDK adds for console warnings and
   * errors, failed requests, and the app going to the background.
   *
   * Breadcrumbs can contain personal data, console messages above all. `beforeAdd` can change or
   * drop any of them.
   */
  breadcrumbs?: boolean | BugSplatBreadcrumbsOptions;
}

/**
 * Result from posting an error report.
 */
export interface BugSplatPostResult {
  /** Whether the post was successful */
  success: boolean;
  /** Error message if the post failed */
  error?: string;
  /** Crash ID assigned to the report, if returned by the server */
  crashId?: number;
  /** Link to the report on bugsplat.com, if returned by the server */
  url?: string;
}

/**
 * Result from submitting user feedback.
 */
export interface BugSplatFeedbackResult {
  /** Whether the feedback submission was successful */
  success: boolean;
  /** Error message if submission failed */
  error?: string;
  /** Crash ID assigned to the feedback submission, if returned by the server */
  crashId?: number;
  /** Link to the report on bugsplat.com, if returned by the server */
  url?: string;
}

/**
 * Event emitted while a native crash or hang report from an earlier session
 * is uploaded. Currently emitted on iOS only.
 */
export type BugSplatCrashReportEvent =
  | {
      /** The report is about to be uploaded. */
      type: 'willSend';
      /** ID of the session the report was recorded in, when known */
      sessionId?: string;
    }
  | {
      /** The report was uploaded. */
      type: 'sent';
      /** ID of the session the report was recorded in, when known */
      sessionId?: string;
    }
  | {
      /** The upload failed. The report stays on disk and is retried on a later launch. */
      type: 'failed';
      /** ID of the session the report was recorded in, when known */
      sessionId?: string;
      /** Description of the upload error */
      error: string;
    };

/**
 * Listener for {@link BugSplatCrashReportEvent}s.
 */
export type BugSplatCrashReportListener = (event: BugSplatCrashReportEvent) => void;

/**
 * Handle returned by `addCrashReportListener`. Call `remove()` to stop listening.
 */
export interface BugSplatSubscription {
  remove(): void;
}

/**
 * Configuration passed to the config plugin via app.json / app.config.js.
 */
export interface BugSplatPluginOptions {
  /**
   * Enable automatic symbol upload for iOS (dSYMs) and Android (.so files).
   * When enabled, credentials must be provided via `symbolUploadClientId` /
   * `symbolUploadClientSecret` or the `BUGSPLAT_CLIENT_ID` / `BUGSPLAT_CLIENT_SECRET`
   * env vars. Requires `@bugsplat/symbol-upload` to be installed.
   */
  enableSymbolUpload?: boolean;
  /** BugSplat API client ID for symbol upload (or set BUGSPLAT_CLIENT_ID env var) */
  symbolUploadClientId?: string;
  /** BugSplat API client secret for symbol upload (or set BUGSPLAT_CLIENT_SECRET env var) */
  symbolUploadClientSecret?: string;
  /**
   * BugSplat database name. Required — the plugin throws at prebuild if missing,
   * blank, or set to an angle-bracket placeholder. Acts as the single source of
   * truth for both symbol upload and the runtime `init()` call.
   */
  database: string;
}
