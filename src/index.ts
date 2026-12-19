export type {
  BugSplatAttachment,
  BugSplatOptions,
  BugSplatInitOptions,
  BugSplatReplayOptions,
  BugSplatBreadcrumb,
  BugSplatBreadcrumbData,
  BugSplatBreadcrumbLevel,
  BugSplatBreadcrumbOptions,
  BugSplatBreadcrumbsOptions,
  BugSplatPostOptions,
  BugSplatPostResult,
  BugSplatFeedbackOptions,
  BugSplatFeedbackResult,
  BugSplatPluginOptions,
  BugSplatCrashReportEvent,
  BugSplatCrashReportListener,
  BugSplatSubscription,
} from './BugsplatExpo.types';

export {
  init,
  post,
  postFeedback,
  setUser,
  setAttribute,
  removeAttribute,
  addAttachment,
  removeAttachment,
  addCrashReportListener,
  pauseReplay,
  resumeReplay,
  addBreadcrumb,
  crash,
  hang,
  nativeAvailable,
} from './BugsplatExpo';

export {
  ErrorBoundary,
  useErrorHandler,
  useFeedback,
  withErrorBoundary,
} from '@bugsplat/react';

export type {
  FallbackProps,
  FallbackElement,
  FallbackRender,
} from '@bugsplat/react';
