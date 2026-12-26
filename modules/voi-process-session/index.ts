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
