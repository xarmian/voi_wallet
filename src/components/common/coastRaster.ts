import { File, Paths } from 'expo-file-system';
import type Svg from 'react-native-svg';
import type { Theme } from '@/constants/themes';

const CAPTURE_VERSION = '1';
const CAPTURE_TIMEOUT_MS = 4000;
const uris = new Map<string, string | undefined>();
const inFlight = new Map<string, number | 'writing'>();
const failed = new Set<string>();
const listeners = new Set<() => void>();

export function rasterKey(backdrop: Theme['backdrop']): string {
  return (
    CAPTURE_VERSION + JSON.stringify(backdrop, Object.keys(backdrop).sort())
  );
}

function rasterName(key: string): string {
  let hash = 5381;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 33) ^ key.charCodeAt(i);
  }
  return `coast-v${CAPTURE_VERSION}-${(hash >>> 0).toString(36)}.png`;
}

function rasterFile(key: string): File {
  return new File(Paths.cache, rasterName(key));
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
  if (getRasterUri(key) || failed.has(key)) return;

  // Android can wait forever for an SVG that never draws. Only the wait for
  // the callback can expire, since all writes for a key share a temporary file.
  const pending = inFlight.get(key);
  const now = Date.now();
  if (
    pending === 'writing' ||
    (pending !== undefined && now - pending < CAPTURE_TIMEOUT_MS)
  )
    return;
  inFlight.set(key, now);

  svg.toDataURL(async (base64) => {
    if (inFlight.get(key) !== now) return;
    inFlight.set(key, 'writing');

    // Write beside the cached PNG and move it into place once complete, so an
    // interrupted write never leaves a partial PNG under the name later launches read.
    const temp = new File(Paths.cache, `${rasterName(key)}.tmp`);
    try {
      if (temp.exists) temp.delete();
      temp.create();
      await temp.write(base64, { encoding: 'base64' });
      const file = rasterFile(key);
      await temp.move(file, { overwrite: true });
      uris.set(key, file.uri);
    } catch {
      failed.add(key);
      try {
        temp.delete();
      } catch {
        // Best effort: the temporary file is never read.
      }
      console.warn('Failed to cache coast backdrop');
      return;
    } finally {
      inFlight.delete(key);
    }
    listeners.forEach((listener) => listener());
  });
}

export function __resetCoastRasterForTests() {
  uris.clear();
  inFlight.clear();
  failed.clear();
  listeners.clear();
}
