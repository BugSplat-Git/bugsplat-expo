const mockPlatform = {
  OS: 'ios',
  constants: {
    osVersion: '18.1',
    reactNativeVersion: { major: 0, minor: 88, patch: 0, prerelease: null },
  },
};

jest.mock('react-native', () => ({
  Platform: mockPlatform,
}));

import { describeEnvironment } from '../environment';

const reactNativeVersion = { major: 0, minor: 88, patch: 0, prerelease: null };

describe('describeEnvironment', () => {
  it('reads React Native\'s Platform by default', () => {
    expect(describeEnvironment()).toBe('React Native 0.88.0 iOS 18.1');
  });

  it('describes iOS with the OS version', () => {
    const platform = { OS: 'ios', constants: { osVersion: '18.1.1', reactNativeVersion } };
    expect(describeEnvironment(platform)).toBe('React Native 0.88.0 iOS 18.1.1');
  });

  it('describes Android with the OS version, API level and device, as the native SDK does', () => {
    const platform = {
      OS: 'android',
      constants: {
        Release: '14',
        Version: 34,
        Manufacturer: 'Google',
        Model: 'Pixel 8',
        reactNativeVersion,
      },
    };
    expect(describeEnvironment(platform)).toBe(
      'React Native 0.88.0 Android 14 (API 34); Google Pixel 8'
    );
  });

  it('leaves out the Android device when it is unknown', () => {
    const platform = { OS: 'android', constants: { Release: '14', Version: 34, reactNativeVersion } };
    expect(describeEnvironment(platform)).toBe('React Native 0.88.0 Android 14 (API 34)');
  });

  it('includes a React Native prerelease tag', () => {
    const platform = {
      OS: 'ios',
      constants: {
        osVersion: '18.1',
        reactNativeVersion: { major: 0, minor: 89, patch: 0, prerelease: 'rc.1' },
      },
    };
    expect(describeEnvironment(platform)).toBe('React Native 0.89.0-rc.1 iOS 18.1');
  });

  it('keeps a numeric React Native prerelease of 0', () => {
    const platform = {
      OS: 'ios',
      constants: {
        osVersion: '18.1',
        reactNativeVersion: { major: 0, minor: 89, patch: 0, prerelease: 0 },
      },
    };
    expect(describeEnvironment(platform)).toBe('React Native 0.89.0-0 iOS 18.1');
  });

  it('names only React Native on a platform it does not know', () => {
    const platform = { OS: 'windows', constants: { osVersion: 10, reactNativeVersion } };
    expect(describeEnvironment(platform)).toBe('React Native 0.88.0');
  });

  it('leaves out the React Native version when it is missing', () => {
    expect(describeEnvironment({ OS: 'ios', constants: { osVersion: '18.1' } })).toBe(
      'React Native iOS 18.1'
    );
  });

  it('is empty when the platform cannot be read', () => {
    const platform = {
      OS: 'ios',
      get constants(): never {
        throw new Error('native module unavailable');
      },
    };
    expect(describeEnvironment(platform)).toBe('');
  });

  it('is cut to the 255 characters BugSplat stores', () => {
    const platform = {
      OS: 'android',
      constants: { Release: '14', Version: 34, Manufacturer: 'Google', Model: 'x'.repeat(300) },
    };
    expect(describeEnvironment(platform)).toHaveLength(255);
  });
});
