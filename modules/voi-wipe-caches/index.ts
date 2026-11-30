import { requireOptionalNativeModule } from 'expo-modules-core';

type VoiWipeCachesNative = {
  clearWebData(): Promise<unknown>;
  clearHttpCache(): Promise<unknown>;
};

// Looked up on each call, never at import: a build without the module loads
// this file, and each call then rejects.
function nativeModule(): VoiWipeCachesNative {
  const native =
    requireOptionalNativeModule<VoiWipeCachesNative>('VoiWipeCaches');
  if (!native) throw new Error('VoiWipeCaches native module unavailable');
  return native;
}

/**
 * Clear WebView data: cookies, storage and caches. Resolves true only when the
 * native side confirmed it.
 */
export async function clearWebData(): Promise<boolean> {
  return (await nativeModule().clearWebData()) === true;
}

/**
 * Clear the HTTP response cache and the HTTP cookies. Resolves true only when
 * the native side reported it done.
 */
export async function clearHttpCache(): Promise<boolean> {
  return (await nativeModule().clearHttpCache()) === true;
}
