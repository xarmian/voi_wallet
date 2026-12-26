import {
  requireNativeModule,
  requireOptionalNativeModule,
} from 'expo-modules-core';
import { Platform } from 'react-native';

export function getNativeProcessSessionId(): string {
  const id: unknown = requireNativeModule('VoiProcessSession').id;
  if (typeof id !== 'string' || id.length === 0)
    throw new Error('Native process session id unavailable');
  return id;
}

/**
 * Take a handled link out of the Android activity. The activity outlives a
 * JavaScript restart, and Linking.getInitialURL() would return the link again.
 * A newer link in the activity stays. Never throws, and does nothing on other
 * platforms or in a build without the native function.
 */
export function forgetLink(url: string): void {
  if (Platform.OS !== 'android') return;
  try {
    requireOptionalNativeModule<{ forgetLink?: (url: string) => void }>(
      'VoiProcessSession'
    )?.forgetLink?.(url);
  } catch {
    // Not logged: the error could hold the link, and a link can hold a key.
  }
}

/**
 * Whether the link that started the app may be opened. iOS keeps that link in
 * the launch options until the process ends, and Linking.getInitialURL() would
 * return it again after a JavaScript restart. True once per process on iOS;
 * always true on other platforms and in a build without the native function.
 * Never throws.
 */
export function takeStartLink(): boolean {
  if (Platform.OS !== 'ios') return true;
  try {
    const answer: unknown = requireOptionalNativeModule<{
      takeStartLink?: () => unknown;
    }>('VoiProcessSession')?.takeStartLink?.();
    return answer !== false;
  } catch {
    return true;
  }
}
