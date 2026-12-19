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
  crash(): void;
  hang(): void;
  addListener(
    eventName: 'onCrashReport',
    listener: (event: NativeCrashReportEvent) => void
  ): EventSubscription;
}

export default requireOptionalNativeModule<BugsplatExpoNativeModule>('BugsplatExpo');
