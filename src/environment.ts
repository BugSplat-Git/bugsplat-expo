import { Platform } from 'react-native';

/**
 * The parts of React Native's `Platform` that say which runtime, OS and device a report comes from.
 * `describeEnvironment()` reads them from `Platform`; tests pass their own.
 */
export interface EnvironmentPlatform {
  OS: string;
  constants: {
    reactNativeVersion?: {
      major: number;
      minor: number;
      patch: number;
      prerelease?: string | number | null;
    };
    /** iOS: the OS version, such as `18.1`. */
    osVersion?: string | number;
    /** Android: the OS version, such as `14`. */
    Release?: string;
    /** Android: the API level, such as `34`. */
    Version?: number;
    /** Android: the device maker, such as `Google`. */
    Manufacturer?: string;
    /** Android: the device model, such as `Pixel 8`. */
    Model?: string;
  };
}

// BugSplat's environment column is 255 characters wide.
const MAX_LENGTH = 255;

/**
 * The React Native version, OS and device this app runs on, for the `environment` field of
 * reports posted from JavaScript: `React Native 0.88.0 iOS 18.1`,
 * `React Native 0.88.0 Android 14 (API 34); Google Pixel 8`.
 *
 * The OS and the device are written the way BugSplat's native SDKs write them, so a JavaScript
 * error and a native crash from the same device can be found with the same search. Empty when
 * the platform can't be read.
 */
export function describeEnvironment(platform: EnvironmentPlatform = Platform): string {
  try {
    return join(describeReactNative(platform), describeOs(platform)).slice(0, MAX_LENGTH);
  } catch {
    return '';
  }
}

function describeReactNative({ constants }: EnvironmentPlatform): string {
  const version = constants.reactNativeVersion;
  if (!version) {
    return 'React Native';
  }
  const { major, minor, patch, prerelease } = version;
  const suffix = prerelease != null && prerelease !== '' ? `-${prerelease}` : '';
  return `React Native ${major}.${minor}.${patch}${suffix}`;
}

function describeOs({ OS, constants }: EnvironmentPlatform): string {
  if (OS === 'ios') {
    return join('iOS', constants.osVersion);
  }
  if (OS === 'android') {
    const { Release, Version, Manufacturer, Model } = constants;
    const os = join('Android', Release, Version != null ? `(API ${Version})` : '');
    const device = join(Manufacturer, Model);
    return device ? `${os}; ${device}` : os;
  }
  return '';
}

function join(...parts: (string | number | undefined)[]): string {
  return parts.filter((part) => part != null && part !== '').join(' ');
}
