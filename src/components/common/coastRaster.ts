import { File, Paths } from 'expo-file-system';
import type Svg from 'react-native-svg';
import type { Theme } from '@/constants/themes';

const CAPTURE_VERSION = '1';
const uris = new Map<string, string | undefined>();
// Both pending and failed captures block retries for this session.
const attempted = new Set<string>();
const listeners = new Set<() => void>();

export function rasterKey(backdrop: Theme['backdrop']): string {
  return (
    CAPTURE_VERSION + JSON.stringify(backdrop, Object.keys(backdrop).sort())
  );
}

function rasterFile(key: string): File {
  let hash = 5381;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 33) ^ key.charCodeAt(i);
  }
  return new File(
    Paths.cache,
    `coast-v${CAPTURE_VERSION}-${(hash >>> 0).toString(36)}.png`
  );
}

export function getRasterUri(key: string): string | undefined {
  if (!uris.has(key)) {
    try {
      const file = rasterFile(key);
      // An empty file means a write was interrupted; capture again.
      uris.set(key, file.exists && file.size > 0 ? file.uri : undefined);
    } catch {
      uris.set(key, undefined);
    }
  }
  return uris.get(key);
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function captureRaster(key: string, svg: Svg) {
  if (getRasterUri(key) || attempted.has(key)) return;
  attempted.add(key);

  svg.toDataURL(async (base64) => {
    let created: File | undefined;
    try {
      const file = rasterFile(key);
      if (!file.exists) {
        file.create();
        created = file;
      }
      await file.write(base64, { encoding: 'base64' });
      uris.set(key, file.uri);
    } catch {
      try {
        created?.delete();
      } catch {
        // Best effort: don't leave an empty PNG for the next launch.
      }
      console.warn('Failed to cache coast backdrop');
      return;
    }
    listeners.forEach((listener) => listener());
  });
}

export function __resetCoastRasterForTests() {
  uris.clear();
  attempted.clear();
  listeners.clear();
}
