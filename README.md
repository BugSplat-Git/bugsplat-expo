[![bugsplat-github-banner-basic-outline](https://user-images.githubusercontent.com/20464226/149019306-3186103c-5315-4dad-a499-4fd1df408475.png)](https://bugsplat.com)
<br/>

# <div align="center">BugSplat</div>

### **<div align="center">Crash and error reporting built for busy developers.</div>**

<div align="center">
    <a href="https://bsky.app/profile/bugsplatco.bsky.social"><img alt="Follow BugSplat on Bluesky" src="https://img.shields.io/badge/Follow%20BugSplat-Bluesky-blue?logo=bluesky&style=social"></a>
    <a href="https://discord.gg/K4KjjRV5ve"><img alt="Join BugSplat on Discord" src="https://img.shields.io/discord/664965194799251487?label=Join%20Discord&logo=Discord&style=social"></a>
    <br/>
    <a href="https://www.npmjs.com/package/@bugsplat/expo"><img alt="@bugsplat/expo on npm" src="https://img.shields.io/npm/v/@bugsplat/expo?label=npm&logo=npm"></a>
</div>

## Introduction

BugSplat's `@bugsplat/expo` package provides crash and error reporting for Expo apps across iOS, Android, and Web. BugSplat provides you with invaluable insight into the issues tripping up your users. Our Expo integration collects native crash reports, JavaScript errors, and custom metadata so that you can fix bugs and deliver a better user experience.

## Installation

```sh
npx expo install @bugsplat/expo expo-blob expo-file-system @bugsplat/react
```

`expo-blob`, `expo-file-system` and `@bugsplat/react` are peer dependencies so that exactly one copy of each ends up in your app. SDK 55 through 58 are supported.

`expo-blob` ships native code that has to match your project's Expo SDK, so install the release line for your SDK — `58.x` for SDK 58, `57.x` for SDK 57, and so on (for example `npm install expo-blob@~58.0.3`). It is not yet listed in Expo's bundled native modules manifest, so `expo install` will not pin it for you.

## Configuration

Add the config plugin to your `app.json` or `app.config.js`:

Credentials for symbol upload can be set via environment variables (`BUGSPLAT_CLIENT_ID`, `BUGSPLAT_CLIENT_SECRET`) or in the plugin config.

```json
{
  "expo": {
    "plugins": [
      ["@bugsplat/expo", {
        "database": "<your-database>",
        "enableSymbolUpload": true
      }],
      ["expo-build-properties", {
        "android": {
          "minSdkVersion": 26
        }
      }]
    ]
  }
}
```

> Replace `<your-database>` with your real BugSplat database name. The plugin rejects angle-bracket placeholders at `expo prebuild` so this exact snippet won't accidentally ship as a configuration.

The `bugsplat-android` SDK requires Android minSdk 26 (Android 8.0+). If your project's minSdk is already >= 26, the `expo-build-properties` plugin is not needed.

The plugin sets up required native permissions (Android) and optionally configures automatic symbol uploads for both platforms. Configure your database in code via `init()`.

### Plugin Options

| Option | Required | Description |
|--------|----------|-------------|
| `database` | **Yes** | BugSplat database name. Throws at `expo prebuild` if missing, empty, or set to a placeholder like `"<your-database>"`. Becomes the source of truth — also used by the runtime `init()` call when read from app code. |
| `enableSymbolUpload` | No | Enable automatic symbol upload for iOS (dSYMs + JS source maps) and Android (.so files + Hermes JS source maps). |
| `symbolUploadClientId` | When `enableSymbolUpload: true` | BugSplat API client ID (or set `BUGSPLAT_CLIENT_ID` env var) |
| `symbolUploadClientSecret` | When `enableSymbolUpload: true` | BugSplat API client secret (or set `BUGSPLAT_CLIENT_SECRET` env var) |

The plugin also validates `expo.name`, `expo.version`, and `expo.android.package` at prebuild — these flow into the symbol-upload scripts so the uploaded identity matches what your app reports at crash time.

### Symbol Upload

Production crash reports require debug symbols to produce readable stack traces. When `enableSymbolUpload` is set, the config plugin automatically uploads symbols during iOS and Android release builds.

For manual uploads or CI/CD workflows, use [`@bugsplat/symbol-upload`](https://github.com/BugSplat-Git/symbol-upload) directly:

```sh
npm install --save-dev @bugsplat/symbol-upload
```

```sh
# Upload iOS dSYMs
npx @bugsplat/symbol-upload \
  -b your-database -a YourApp -v 1.0.0 \
  -i $BUGSPLAT_CLIENT_ID -s $BUGSPLAT_CLIENT_SECRET \
  -d /path/to/build/Products/Release-iphoneos \
  -f "**/*.dSYM"

# Upload Android .so files (converted to .sym)
npx @bugsplat/symbol-upload \
  -b your-database -a YourApp -v 1.0.0 \
  -i $BUGSPLAT_CLIENT_ID -s $BUGSPLAT_CLIENT_SECRET \
  -d android/app/build/intermediates/merged_native_libs \
  -f "**/*.so" -m

# Upload JavaScript source maps (after npx expo export --source-maps)
npx @bugsplat/symbol-upload \
  -b your-database -a YourApp -v 1.0.0 \
  -i $BUGSPLAT_CLIENT_ID -s $BUGSPLAT_CLIENT_SECRET \
  -d dist \
  -f "**/*.map"
```

Run `npx @bugsplat/symbol-upload --help` for all options.

## Usage

### Initialize

```typescript
import { init } from '@bugsplat/expo';

await init('your-database', 'YourApp', '1.0.0', {
  userName: 'user@example.com',
  userEmail: 'user@example.com',
  appKey: 'optional-key',
});
```

### Uncaught Errors and Promise Rejections

`init()` installs handlers that post uncaught JS errors and unhandled promise rejections to BugSplat:

- **iOS and Android** (including Expo Go): an `ErrorUtils` global handler, which posts the error and then calls the handler that was installed before it, and a Hermes promise rejection tracker. For a fatal error the previous handler, which ends the app in a release build, runs once the report is posted or after 3 seconds. A fatal JS error in a release build also produces a native crash report, as before.
- **Web**: `error` and `unhandledrejection` listeners on `window`.

Rejection tracking needs Hermes, the default engine. To install none of these handlers, pass `enableGlobalErrorHandlers: false` to `init()`.

### Report Errors

```typescript
import { post } from '@bugsplat/expo';

try {
  riskyOperation();
} catch (error) {
  const result = await post(error);
  console.log(result.success ? `Reported as crash ${result.crashId}` : result.error);
}
```

`result.crashId` is the ID BugSplat assigned to the report, and `result.url` links to it when the server returns one.

### Set User Info

```typescript
import { setUser } from '@bugsplat/expo';

setUser('Jane Doe', 'jane@example.com');
```

### Set Custom Attributes

```typescript
import { setAttribute } from '@bugsplat/expo';

setAttribute('build_type', 'production');
```

### Attach Files to Crash Reports

```typescript
import { addAttachment } from '@bugsplat/expo';
import { File, Paths } from 'expo-file-system';

const log = new File(Paths.document, 'session.log');
addAttachment(log.uri);
```

`addAttachment` takes an absolute path or a `file://` URI and can be called before or after `init()`. Files are read when the report is built and skipped if they do not exist. This applies to native crash and hang reports on iOS and Android; to attach files to a report sent with `post()`, use its `attachments` option.

- **iOS**: crash and hang reports are built on the next launch. The files attached are the ones that were configured in the session that crashed, read from the same paths at that point.
- **Android**: Crashpad copies the files at crash time on Android 11 and earlier. On Android 12 and later the crash is reported from the system tombstone on the next launch, and the files are read then.

Because of this, write each launch's file to its own path (for example with a timestamp in the name) rather than overwriting one file on startup, or the report for the crashed session will carry the new launch's contents.

### Replay (experimental)

> **Replay can contain personal data.** It takes screenshots of your app, so it records names, chat, account and payment details, and what people type. It is off by default. Pause it on private screens, or leave it off.

Replay shows what was on screen in the seconds before a crash. With `replay: true`, the SDK takes a screenshot every second, keeps the last 20, and attaches them to crash and error reports as one file, `replay.bsr`. BugSplat plays it on the Crash page. Nothing is uploaded unless a report is sent. Replay works on iOS and Android.

```typescript
import { init, pauseReplay, resumeReplay } from '@bugsplat/expo';

await init('your-database', 'YourApp', '1.0.0', { replay: true });

pauseReplay();   // before a private screen opens
resumeReplay();  // after it has closed
```

Screenshots taken before a pause are kept. You can call `pauseReplay()` before `init()`.

Replay is experimental: its options and the file format may change in a minor release. To change how screenshots are taken, pass an object in place of `true`:

| Option | Default | Description |
|--------|---------|-------------|
| `intervalMs` | `1000` | Milliseconds between screenshots, from 100 to 60,000 |
| `frameCount` | `20` | Screenshots kept, up to 120 |
| `slotCapacityKB` | `96` | Space for one screenshot, from 4 to 1024. One that doesn't fit is saved again at a lower quality, and skipped if it still doesn't fit |
| `maxSize` | `640` | Longer side of a screenshot in pixels, from 64 to 4096 |

| Report | Carries the replay |
|--------|--------------------|
| iOS native crashes and fatal hangs | Yes, from the run that crashed |
| Android native crashes | Yes, from the run that crashed |
| `post()`, uncaught errors, promise rejections and `ErrorBoundary` | Yes |
| Android ANRs, and `postFeedback()` | No |

What the screenshots show differs a little between platforms:

| On screen | iOS | Android |
|-----------|-----|---------|
| React Native `<Modal>` | Yes | Yes |
| `Alert.alert()` | Yes | No, the screen behind it is shown |
| Password fields (`secureTextEntry`) | Left blank | Shown as dots, but Android can briefly show the last character typed |
| A window marked `FLAG_SECURE`, for example by `expo-screen-capture` | Not applicable | No screenshot is taken |
| Keyboard, status bar and other apps | No | No |
| Video, maps, camera and OpenGL views | May be blank | Blank when they use a `SurfaceView` |

No screenshots are taken while the app is in the background, and one identical to the last is skipped. The recording takes up to 2 MB on the device with the default options. An earlier run's recording is deleted at a later launch, or at the next launch if replay is off.

On iOS a screenshot has to be taken on the main thread. It took about 45 ms on an iPhone 17 Pro Max, so an animation driven from the main thread can stutter once a second. To keep scrolling smooth, no screenshots are taken while the user is scrolling: a crash in the middle of a scroll shows the screen from just before it. On Android the main thread is busy for less than a millisecond.

A replay adds about 25 KB per screenshot to a report, or about 500 KB with the default options. An uncaught error that ends the app has 3 seconds to upload, so on a slow connection a report with a replay can be lost where a smaller one would have been sent.

Replay does nothing in Expo Go and on web, apart from logging one warning. A web page can't take a screenshot of itself without asking the user for permission.

### Breadcrumbs (experimental)

> **Breadcrumbs can contain personal data.** Your app's console warnings and errors are kept too, with whatever your app logs in them. Breadcrumbs are off by default. Use `beforeAdd` to change or drop entries, or turn off console messages.

Breadcrumbs are a timeline of what happened before a crash: messages your app adds, and a few the SDK adds. With `breadcrumbs: true`, the SDK keeps the latest 256 and attaches them to reports as one file, `breadcrumbs.bsb`. BugSplat shows them on the Crash page. Nothing is uploaded unless a report is sent. Breadcrumbs work with or without replay, on iOS, Android, and web, and in Expo Go.

```typescript
import { addBreadcrumb, init } from '@bugsplat/expo';

await init('your-database', 'YourApp', '1.0.0', { breadcrumbs: true });

addBreadcrumb('Opened settings', { category: 'ui', data: { tab: 'privacy' } });
```

The second argument is optional. `category` is a short tag (default `default`), `level` is `debug`, `info`, `warning`, `error`, or `fatal` (default `info`), and `data` holds strings, numbers, and booleans. An entry that equals the one before it adds to that entry's repeat count. Entries added before `init()` are kept if it turns breadcrumbs on.

The SDK adds these by itself:

| Breadcrumb | Category | Switch in `automatic` |
|------------|----------|-----------------------|
| The app goes to the background or returns to the foreground | `lifecycle` | `lifecycle` |
| A `fetch()` or `XMLHttpRequest` call fails, or returns a status of 400 or more. It has the method, the status, and the URL without credentials and query string, never headers or bodies | `network` | `network` |
| `console.warn()` and `console.error()` | `log` | `console` |

Calls made with `fetch` imported from `expo/fetch` are not recorded. The global `fetch` is.

Breadcrumbs are experimental: the options and the file format may change in a minor release. To change what is kept, pass an object in place of `true`:

```typescript
await init('your-database', 'YourApp', '1.0.0', {
  breadcrumbs: {
    automatic: { console: false },
    beforeAdd: (breadcrumb) => {
      if (breadcrumb.category === 'chat') return null; // drop it
      breadcrumb.message = breadcrumb.message.replace(/\S+@\S+/g, '[email]');
      return breadcrumb;
    },
  },
});
```

| Option | Default | Description |
|--------|---------|-------------|
| `automatic` | All on | `lifecycle`, `network`, and `console`: set one to `false` to turn it off |
| `logLevel` | `'warning'` | The lowest console level to keep. `'info'` adds `console.log()` and `console.info()` |
| `beforeAdd` | None | Called with every breadcrumb. Change it, or return `null` to drop it. A breadcrumb is dropped if this throws |

| Report | Carries the breadcrumbs |
|--------|-------------------------|
| iOS native crashes and fatal hangs | Yes, from the run that crashed |
| Android native crashes | Yes, from the run that crashed |
| `post()`, uncaught errors, promise rejections, `ErrorBoundary`, and `postFeedback()` | Yes |
| Android ANRs | No |

On iOS and Android, each entry is on disk before `addBreadcrumb()` returns, so one added right before a native crash is in the report. The file takes 512 KB on the device. A category can be up to 64 bytes, and the category, message, and data up to 2,008 bytes together: a longer message is cut, and data that doesn't fit is left out. An earlier run's file is deleted at a later launch, or at the next launch if breadcrumbs are off.

### Crash Report Upload Events

```typescript
import { addCrashReportListener, init } from '@bugsplat/expo';

const subscription = addCrashReportListener((event) => {
  // event.type is 'willSend', 'sent' or 'failed'
  console.log(event.type, event.sessionId, event.type === 'failed' ? event.error : '');
});

await init('your-database', 'YourApp', '1.0.0');
```

Native crash and hang reports from an earlier session upload during `init()`, so add the listener first. Events are emitted on iOS only; on Android, web and in Expo Go the listener is never called. The events don't include the crash ID or report URL yet, because bugsplat-apple does not pass them to its delegate.

### Test Crash

```typescript
import { crash } from '@bugsplat/expo';

// Triggers a native crash (iOS/Android) or throws an error (web)
crash();
```

### Trigger a Native Hang (ANR)

```typescript
import { hang } from '@bugsplat/expo';

// Freezes the UI thread in a native loop. On Android the system ANR detector
// fires after ~5s of unresponsive input and BugSplat captures a dump with
// symbolicated native frames. On iOS the bundled BugSplat-Apple hang tracker
// persists a fatal-hang report after the main thread stays unresponsive past
// its threshold (~2s by default); the report uploads on the next app launch.
hang();
```

### Error Boundary

Wrap your component tree in `<ErrorBoundary>` to catch React render errors and report them to BugSplat automatically. Works identically on iOS, Android, and Web.

```tsx
import { ErrorBoundary } from '@bugsplat/expo';

function App() {
  return (
    <ErrorBoundary fallback={<Text>Something went wrong</Text>}>
      <MyComponent />
    </ErrorBoundary>
  );
}
```

The fallback prop accepts a React node or a render function:

```tsx
<ErrorBoundary
  fallback={({ error, resetErrorBoundary }) => (
    <View>
      <Text>{error.message}</Text>
      <Button title="Try again" onPress={resetErrorBoundary} />
    </View>
  )}
>
  <MyComponent />
</ErrorBoundary>
```

### Collecting user input before posting

By default, `<ErrorBoundary>` posts to BugSplat the moment it catches an error. If you'd rather give the user a chance to describe what they were doing first — and bundle that into a single report instead of two — set `disablePost` on the boundary and post manually from your fallback:

`<ErrorBoundary>` is a class component, so hooks can't live directly inside its `fallback` render prop — extract the fallback into its own functional component:

```tsx
import { useRef, useState } from 'react';
import { ErrorBoundary, post, type FallbackProps } from '@bugsplat/expo';
import { Text, TextInput, Button, View } from 'react-native';

function ErrorFallback({ error, componentStack, resetErrorBoundary }: FallbackProps) {
  const [description, setDescription] = useState('');
  const posted = useRef(false);

  const submit = async () => {
    if (posted.current) return;
    posted.current = true;
    await post(error, {
      description,
      attributes: { route: 'tasks/123' },
      attachments: componentStack
        ? [{
            filename: 'componentStack.txt',
            data: new Blob([componentStack], { type: 'text/plain' }),
          }]
        : undefined,
    });
  };

  return (
    <View>
      <Text>Something went wrong: {error.message}</Text>
      <TextInput value={description} onChangeText={setDescription} />
      <Button title="Submit" onPress={submit} />
      <Button title="Dismiss" onPress={() => { submit(); resetErrorBoundary(); }} />
    </View>
  );
}

<ErrorBoundary disablePost fallback={(props) => <ErrorFallback {...props} />}>
  <App />
</ErrorBoundary>
```

A few notes on this pattern:

- `post()` is **not** idempotent. The `useRef` guard is the consumer's responsibility — without it, a fast double-tap (or "Submit then Dismiss") would fire two reports. `useRef` updates synchronously, so it guards taps that land in the same render window; `useState` would not.
- `componentStack` is wrapped in a `Blob`. On native, attachments can also be a `Uint8Array` or a `{ uri, type }` file reference (e.g. an `expo-image-picker` asset); `@bugsplat/expo` reads file references from disk with `expo-file-system` when the report is posted.
- `attributes` becomes a queryable column in the BugSplat dashboard — useful for filtering crashes by route, feature flag, build channel, etc.
- If posting fails and you want retry, check the `success` property of the value returned by `post()` and reset `posted.current` accordingly. The recipe doesn't show this to keep it minimal.

### Shake to Send Feedback

A common pattern: let users shake the device to open a feedback dialog. `@bugsplat/expo` doesn't bundle a shake detector (to keep the package narrow), but wiring one up takes ~30 lines using [`expo-sensors`](https://docs.expo.dev/versions/latest/sdk/sensors/).

```sh
npx expo install expo-sensors
```

```tsx
import { useEffect, useRef, useState } from 'react';
import { Accelerometer } from 'expo-sensors';
import { postFeedback } from '@bugsplat/expo';

function useShake(onShake: () => void, enabled = true) {
  const lastFire = useRef(0);
  const cb = useRef(onShake);
  cb.current = onShake;
  useEffect(() => {
    if (!enabled) return;
    Accelerometer.setUpdateInterval(100);
    const sub = Accelerometer.addListener(({ x, y, z }) => {
      // values are in g-units; magnitude ≈ 1 at rest (gravity)
      if (Math.abs(Math.sqrt(x * x + y * y + z * z) - 1) < 1.2) return;
      const now = Date.now();
      if (now - lastFire.current < 1500) return; // 1.5s cooldown
      lastFire.current = now;
      cb.current();
    });
    return () => sub.remove();
  }, [enabled]);
}

function App() {
  const [open, setOpen] = useState(false);
  // Auto-disabled while the modal is open so the user's input shake
  // can't bounce them right back into it.
  useShake(() => setOpen(true), !open);
  return /* ... feedback modal that calls postFeedback() on submit ... */;
}
```

**Testing**: real iOS/Android devices work out of the box. The Android emulator can simulate shake via Extended Controls → Virtual sensors. The iOS Simulator's `Device → Shake` menu (Ctrl+⌘+Z) does **not** fire accelerometer data — it sends `UIEventSubtypeMotionShake`, a different channel. If iOS Simulator testability matters to you, swap `expo-sensors` for [`react-native-shake`](https://github.com/clecoffre/react-native-shake), which listens to both channels (tradeoff: it's a third-party native module and will crash the app on startup if you forget to run `npx expo prebuild --clean` after install).

### User Feedback

Submit user feedback tied to your BugSplat database. Works on iOS, Android, and Web.

Imperative API — call from anywhere after `init()`:

```typescript
import { postFeedback } from '@bugsplat/expo';

const result = await postFeedback('Bug', {
  description: 'Nothing happens when I tap sign in',
});
console.log(result.success ? `Feedback #${result.crashId} posted` : result.error);
```

React hook — useful for driving a feedback form with built-in loading/error state:

```tsx
import { useFeedback } from '@bugsplat/expo';

function FeedbackForm() {
  const { postFeedback, loading, error } = useFeedback();

  return (
    <Button
      title={loading ? 'Sending…' : 'Send feedback'}
      disabled={loading}
      onPress={() =>
        postFeedback('Bug', {
          description: 'Nothing happens when I tap sign in',
        })
      }
    />
  );
}
```

## How It Works

| Platform | Native Crashes | JS Error Reporting |
|----------|---------------|-------------------|
| **iOS** | [bugsplat-apple](https://github.com/BugSplat-Git/bugsplat-apple) (PLCrashReporter) | HTTP POST to `/post/js/` |
| **Android** | [bugsplat-android](https://github.com/BugSplat-Git/bugsplat-android) (Crashpad) | HTTP POST to `/post/js/` |
| **Web** | N/A | [bugsplat-js](https://github.com/BugSplat-Git/bugsplat-js) |

Reports posted from JavaScript include an environment that you can search for in BugSplat. On iOS and Android it holds the React Native version, the OS and, on Android, the device: `React Native 0.88.0 iOS 18.1` or `React Native 0.88.0 Android 14 (API 34); Google Pixel 8`. On web it holds the browser and the OS, such as `Chrome 131 Windows`. The environment is sent when the installed `bugsplat` package is 9.3.4 or newer. If your lockfile holds an older version, run `npm update bugsplat`.

Native crash and hang reports include an environment too, with the OS version, build and architecture: `iOS 18.1 (22B83) arm64` or `Android 13 (TE1A.220922.031) arm64-v8a`. Avoid naming one of your own attributes `environment`: on Android 8–11, native crashes would report your value in that field instead.

## API

### `init(database, application, version, options?)`

Initialize BugSplat crash reporting. Must be called before other functions.

**Options:**
- `appKey?: string` - Queryable metadata key
- `userName?: string` - User name for reports
- `userEmail?: string` - User email for reports
- `autoSubmitCrashReport?: boolean` - Auto-submit crashes (iOS only, default: true)
- `enableHangDetection?: boolean` - Native hang detection (iOS only, default: true)
- `hangDetectionThreshold?: number` - Seconds before the main thread counts as hung (iOS only, default: 2)
- `attributes?: Record<string, string>` - Custom key-value attributes
- `attachments?: string[]` - File paths or `file://` URIs to attach to native crash reports (iOS and Android)
- `description?: string` - Default description
- `enableGlobalErrorHandlers?: boolean` - Report uncaught JS errors and unhandled promise rejections (default: true)
- `replay?: boolean | BugSplatReplayOptions` - Experimental. Attach the last screenshots before a crash, which can contain personal data (iOS and Android, default: false). See [Replay](#replay-experimental)
- `breadcrumbs?: boolean | BugSplatBreadcrumbsOptions` - Experimental. Attach the latest breadcrumbs, which can contain personal data (default: false). See [Breadcrumbs](#breadcrumbs-experimental)

### `post(error, options?)`

Manually report an error. Returns `{ success: boolean, error?: string, crashId?: number, url?: string }`.

### `postFeedback(group, options?)`

Submit user feedback. `group` is the group to file the report under (required), such as `Bug`, `Friction`, `Configuration` or `Idea`, or a narrower one such as `UX (Menus)`. `options.description` holds the specifics of one report. Returns `{ success: boolean, error?: string, crashId?: number, url?: string }`.

### `useFeedback()`

React hook returning `{ postFeedback, loading, response, error }` for driving feedback forms.

### `ErrorBoundary`

React error boundary that reports render errors to BugSplat automatically. Accepts a `fallback` (ReactNode or render function receiving `{ error, componentStack, response, resetErrorBoundary }`).

### `setUser(name, email)`

Update user info for subsequent reports.

### `setAttribute(key, value)` / `removeAttribute(key)`

Set or remove a custom attribute on subsequent reports.

### `addAttachment(path)` / `removeAttachment(path)`

Add or remove a file to attach to native crash reports (iOS and Android). No-op with a warning on web and in Expo Go.

### `addCrashReportListener(listener)`

Listen for native crash report uploads (iOS only). Returns a subscription with `remove()`.

### `addBreadcrumb(message, options?)`

Experimental. Leave a breadcrumb for the next report. Does nothing while breadcrumbs are off.

- `options.category?: string` - A short tag such as `navigation`, `ui`, or `network` (default: `default`)
- `options.level?: 'debug' | 'info' | 'warning' | 'error' | 'fatal'` - Default: `info`
- `options.data?: Record<string, string | number | boolean>`

### `pauseReplay()` / `resumeReplay()`

Experimental. Stop and restart replay screenshots, for example around a screen with personal data. No-op when replay is off, on web and in Expo Go.

### `crash()`

Trigger a test crash to verify integration.

### `hang()`

Freeze the UI thread in a native loop. On Android this produces a real ANR with symbolicated native frames; on iOS the BugSplat-Apple hang tracker persists a fatal-hang report after the unresponsiveness threshold (~2s) and uploads it on next launch. Requires a development build — no-op in Expo Go.

## Expo Go

`@bugsplat/expo` works in Expo Go with reduced functionality. Since native modules are not available in Expo Go, native crash reporting is disabled. JS error reporting (`init()`, `post()`, `postFeedback()`, `setUser()`, `setAttribute()`, `ErrorBoundary`) still works via an HTTP fallback. A warning is logged at `init()` to let you know native crash reporting is inactive.

To test full native crash reporting, use a **release build** (see [Testing Native Crashes](#testing-native-crashes) below). Development builds include a debugger that intercepts crashes before BugSplat can capture them.

## Testing Native Crashes

To test native crash reporting, you must run a **release build** — the debugger intercepts crashes in debug builds.

```sh
# iOS
npx expo run:ios --configuration Release

# Android
npx expo run:android --variant release
```

**iOS**: Crash reports are captured at crash time by PLCrashReporter and **uploaded on the next app launch** when `init()` is called again. After triggering a test crash, relaunch the app and call `init()` to upload the pending report.

**Android**: On Android 11 and earlier, crash reports are captured and **uploaded immediately at crash time** by the Crashpad handler process. On Android 12 and later, native crashes are reported from the system tombstone **on the next app launch** when `init()` is called.

### Testing Native Hangs (ANRs)

`hang()` blocks the main thread in a native loop. The handling differs slightly per platform:

- **Android**: the system ANR detector fires after ~5 seconds of unresponsive input and BugSplat captures a dump with symbolicated native frames immediately.
- **iOS**: the bundled BugSplat-Apple hang tracker persists a fatal-hang report once the main thread stays unresponsive past its threshold (~2s). The report uploads on the next app launch.

To trigger and verify:

1. Call `hang()` (e.g. from a debug button).
2. **Android**: tap the screen a few times — the system "App not responding" dialog appears, dump is captured.
3. **iOS**: force-quit from the app switcher once the UI freezes (or wait for the OS watchdog).
4. Relaunch the app. The hang report uploads on next launch alongside any pending crash reports.

## Troubleshooting

### Android: Crashes not uploading on emulator

The Crashpad handler process requires native libraries to be extracted to disk. The `@bugsplat/expo` config plugin turns on legacy JNI packaging automatically by setting `expo.useLegacyPackaging=true` in `android/gradle.properties` (the same setting as `expo-build-properties`' `android.useLegacyPackaging`, so don't set that one to `false`). It does not set `android:extractNativeLibs` in the manifest, because the Android Gradle Plugin used by Expo SDK 58 fails the build on it. If you're still not seeing crashes:

- Use a **`google_apis`** emulator image (not `google_apis_playstore`). The Play Store emulator images have restrictions that prevent Crashpad's handler process from executing.
- Alternatively, test on a **physical Android device** where this is not an issue.

### iOS: No crash report after test crash

Make sure you **relaunch the app and call `init()` again** after the crash. PLCrashReporter saves the crash to disk and uploads it on the next launch.

## License

MIT
