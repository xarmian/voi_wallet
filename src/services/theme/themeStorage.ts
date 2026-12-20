import AsyncStorage from '@react-native-async-storage/async-storage';
import { wipeEpoch, wipedSince } from '@/services/wipe/gate';

const NFT_THEME_STORAGE_KEY = '@voi_wallet_nft_theme';
const NFT_THEME_COLORS_STORAGE_KEY = '@voi_wallet_nft_theme_colors';
const NFT_THEME_PREFERRED_MODE_KEY = '@voi_wallet_nft_theme_mode';
const NFT_THEME_ENABLED_KEY = '@voi_wallet_nft_theme_enabled';
const NFT_THEME_PALETTE_INDEX_KEY = '@voi_wallet_nft_theme_palette_index';
const NFT_THEME_BACKGROUND_ENABLED_KEY =
  '@voi_wallet_nft_theme_background_enabled';
const NFT_THEME_OVERLAY_INTENSITY_KEY =
  '@voi_wallet_nft_theme_overlay_intensity';

export interface NFTThemeData {
  contractId: number;
  tokenId: string;
  imageUrl: string;
  nftName?: string;
}

export interface StoredNFTTheme {
  nftData: NFTThemeData;
  timestamp: number;
  preferredMode?: 'light' | 'dark';
  backgroundImageEnabled?: boolean;
}

const isIdPart = (value: unknown): boolean =>
  (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && value.length > 0);

/**
 * A pick is usable only with a non-empty image URL and primitive token ids:
 * stored and restored values come from storage or a backup file, and the
 * settings screens render the ids as text.
 */
export function hasWallpaperImage(
  data: NFTThemeData | null | undefined
): boolean {
  return (
    typeof data?.imageUrl === 'string' &&
    data.imageUrl.trim().length > 0 &&
    isIdPart(data.contractId) &&
    isIdPart(data.tokenId)
  );
}

// Writes to the stored pick run one at a time, so a toggle's read-then-write
// never interleaves with another toggle, a new pick or a clear.
let pickWrites: Promise<unknown> = Promise.resolve();
function serialPickWrite<T>(write: () => Promise<T>): Promise<T> {
  const run = pickWrites.then(write, write);
  pickWrites = run.catch(() => undefined);
  return run;
}

// The default captures the caller's epoch at call time, before the queue wait.
export async function saveNFTTheme(
  nftData: NFTThemeData,
  preferredMode: 'light' | 'dark' = 'light',
  backgroundImageEnabled = true,
  epoch: number = wipeEpoch()
): Promise<void> {
  const storedTheme: StoredNFTTheme = {
    nftData,
    timestamp: Date.now(),
    preferredMode,
    backgroundImageEnabled,
  };
  await serialPickWrite(async () => {
    if (wipedSince(epoch)) return;
    await AsyncStorage.setItem(
      NFT_THEME_STORAGE_KEY,
      JSON.stringify(storedTheme)
    );
  });
}

/** Restore through the pick queue with the caller's wipe epoch, like every other pick writer. */
export function restoreNFTThemePick(
  serialized: string,
  epoch: number
): Promise<void> {
  return serialPickWrite(async () => {
    if (wipedSince(epoch)) return;
    await AsyncStorage.setItem(NFT_THEME_STORAGE_KEY, serialized);
  });
}

/**
 * Load NFT theme data from storage
 */
export async function loadNFTTheme(): Promise<StoredNFTTheme | null> {
  try {
    const storedData = await AsyncStorage.getItem(NFT_THEME_STORAGE_KEY);
    if (!storedData) {
      return null;
    }

    const stored: StoredNFTTheme | null = JSON.parse(storedData);
    return hasWallpaperImage(stored?.nftData) ? stored : null;
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      console.error('Failed to load NFT theme:', error);
    }
    return null;
  }
}

/**
 * Clear NFT theme data from storage
 */
export async function clearNFTTheme(): Promise<void> {
  try {
    await serialPickWrite(() =>
      AsyncStorage.multiRemove([
        NFT_THEME_STORAGE_KEY,
        NFT_THEME_COLORS_STORAGE_KEY,
        NFT_THEME_PREFERRED_MODE_KEY,
      ])
    );
  } catch (error) {
    console.error('Failed to clear NFT theme:', error);
    throw error;
  }
}

/**
 * Check if an NFT theme is currently stored
 */
export async function hasNFTTheme(): Promise<boolean> {
  return (await loadNFTTheme()) !== null;
}

export async function getNFTThemeData(): Promise<NFTThemeData | null> {
  return (await loadNFTTheme())?.nftData ?? null;
}

/**
 * Load NFT theme enabled state from storage
 */
export async function loadNFTThemeEnabled(): Promise<boolean> {
  try {
    const value = await AsyncStorage.getItem(NFT_THEME_ENABLED_KEY);
    return value === 'true';
  } catch (error) {
    console.error('Failed to load NFT theme enabled state:', error);
    return false;
  }
}

/**
 * Save NFT theme enabled state to storage
 */
export async function saveNFTThemeEnabled(enabled: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(
      NFT_THEME_ENABLED_KEY,
      enabled ? 'true' : 'false'
    );
  } catch (error) {
    console.error('Failed to save NFT theme enabled state:', error);
    throw error;
  }
}

/**
 * Load selected palette index from storage
 */
export async function loadSelectedPaletteIndex(): Promise<number> {
  try {
    const value = await AsyncStorage.getItem(NFT_THEME_PALETTE_INDEX_KEY);
    return value ? parseInt(value, 10) : 0;
  } catch (error) {
    console.error('Failed to load selected palette index:', error);
    return 0;
  }
}

/**
 * Save selected palette index to storage
 */
export async function saveSelectedPaletteIndex(index: number): Promise<void> {
  try {
    await AsyncStorage.setItem(NFT_THEME_PALETTE_INDEX_KEY, index.toString());
  } catch (error) {
    console.error('Failed to save selected palette index:', error);
    throw error;
  }
}

/**
 * Load background image enabled state from storage. The preference saved with
 * the pick wins over the separate key, as it always has; the key covers picks
 * saved without one.
 */
export async function loadBackgroundImageEnabled(
  savedWithPick?: boolean
): Promise<boolean> {
  if (typeof savedWithPick === 'boolean') return savedWithPick;
  try {
    const value = await AsyncStorage.getItem(NFT_THEME_BACKGROUND_ENABLED_KEY);
    return value !== 'false';
  } catch (error) {
    console.error('Failed to load background image enabled state:', error);
    return true;
  }
}

/**
 * Save background image enabled state to storage, in the separate key and in
 * the stored pick, so the toggle survives a relaunch.
 */
export async function saveBackgroundImageEnabled(
  enabled: boolean,
  epoch: number = wipeEpoch()
): Promise<void> {
  try {
    await serialPickWrite(async () => {
      await AsyncStorage.setItem(
        NFT_THEME_BACKGROUND_ENABLED_KEY,
        enabled ? 'true' : 'false'
      );
      // The caller's epoch covers both the queue wait and the pick read.
      const stored = await loadNFTTheme();
      if (wipedSince(epoch) || !stored) return;
      await AsyncStorage.setItem(
        NFT_THEME_STORAGE_KEY,
        JSON.stringify({ ...stored, backgroundImageEnabled: enabled })
      );
    });
  } catch (error) {
    console.error('Failed to save background image enabled state:', error);
    throw error;
  }
}

/**
 * Load overlay intensity from storage
 * @returns intensity value between 0 and 1, defaults to 0.5
 */
export async function loadOverlayIntensity(): Promise<number> {
  try {
    const value = await AsyncStorage.getItem(NFT_THEME_OVERLAY_INTENSITY_KEY);
    return value !== null ? parseFloat(value) : 0.5;
  } catch (error) {
    console.error('Failed to load overlay intensity:', error);
    return 0.5;
  }
}

/**
 * Save overlay intensity to storage
 * @param intensity value between 0 and 1
 */
export async function saveOverlayIntensity(intensity: number): Promise<void> {
  try {
    await AsyncStorage.setItem(
      NFT_THEME_OVERLAY_INTENSITY_KEY,
      intensity.toString()
    );
  } catch (error) {
    console.error('Failed to save overlay intensity:', error);
    throw error;
  }
}
