import { requireOptionalNativeModule, type EventSubscription } from 'expo';

/** Payload of the native `onCrashReport` event (iOS only). */
export interface NativeCrashReportEvent {
  type: 'willSend' | 'sent' | 'failed';
  sessionId?: string;
  error?: string;
}

export interface BugsplatExpoNativeModule {
  init(
    database: string,
    application: string,
    version: string,
    options?: Record<string, unknown>
  ): Promise<void>;
  setUser(name: string, email: string): void;
  setAttribute(key: string, value: string): void;
  removeAttribute(key: string): void;
  addAttachment(path: string): void;
  removeAttachment(path: string): void;
  pauseReplay(): void;
  resumeReplay(): void;
  /** The `replay.bsr` of this run, or null when it has no frame yet. */
  readReplay(): Promise<Uint8Array | null>;
  /** The `breadcrumbs.bsb` of this run, or null when it has no entry yet. */
  readBreadcrumbs(): Uint8Array | null;
  /** Writes to this run's `breadcrumbs.bsb` before it returns. */
  writeBreadcrumbs(offset: number, bytes: Uint8Array): void;
  crash(): void;
  hang(): void;
  addListener(
    eventName: 'onCrashReport',
    listener: (event: NativeCrashReportEvent) => void
  ): EventSubscription;
}

export default requireOptionalNativeModule<BugsplatExpoNativeModule>('BugsplatExpo');
