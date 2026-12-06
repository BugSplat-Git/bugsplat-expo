export type {
  BugSplatAttachment,
  BugSplatOptions,
  BugSplatOptions as BugSplatPostOptions,
  BugSplatOptions as BugSplatFeedbackOptions,
} from '@bugsplat/react';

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
