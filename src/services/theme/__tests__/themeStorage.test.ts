import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  loadNFTTheme,
  restoreNFTThemePick,
  saveBackgroundImageEnabled,
  saveNFTTheme,
} from '../themeStorage';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
  wipeEpoch,
} from '@/services/wipe/gate';
import { key, legacy, pick, nftData } from './wallpaperFixtures';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

beforeEach(async () => {
  await AsyncStorage.clear();
});

async function holdPickQueue() {
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(AsyncStorage.setItem).mockReturnValueOnce(hold);
  const first = saveNFTTheme(nftData);
  await Promise.resolve();
  expect(AsyncStorage.setItem).toHaveBeenCalledWith(key, expect.any(String));
  return { first, release };
}

it('skips a queued pick when a wipe starts while it waits', async () => {
  const { first, release } = await holdPickQueue();
  const saving = saveNFTTheme(nftData);
  runWipeResets();
  await AsyncStorage.removeItem(key);
  release();
  await Promise.all([first, saving]);
  expect(await AsyncStorage.getItem(key)).toBeNull();
});

it('skips a pick saved with an epoch captured before a wipe', async () => {
  const epoch = wipeEpoch();
  runWipeResets();
  await saveNFTTheme(nftData, 'light', true, epoch);
  expect(await AsyncStorage.getItem(key)).toBeNull();
});

it("uses the caller's epoch for a queued background toggle", async () => {
  await AsyncStorage.setItem(key, JSON.stringify(pick));
  const { first, release } = await holdPickQueue();
  const toggling = saveBackgroundImageEnabled(false);
  runWipeResets();
  // The sweep removes the pick after the queued read sees the old value.
  jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async () => {
    const [[, value]] = await AsyncStorage.multiGet([key]);
    await AsyncStorage.removeItem(key);
    return value;
  });
  release();
  await Promise.all([first, toggling]);
  expect(await AsyncStorage.getItem(key + '_background_enabled')).toBe('false');
  expect(await AsyncStorage.getItem(key)).toBeNull();
});

it('restores the exact serialized pick without a wipe', async () => {
  const serialized = JSON.stringify(pick, null, 2);
  await restoreNFTThemePick(serialized, wipeEpoch());
  expect(await AsyncStorage.getItem(key)).toBe(serialized);
});

it('skips a restored pick with an epoch captured before a wipe', async () => {
  const epoch = wipeEpoch();
  runWipeResets();
  await restoreNFTThemePick(JSON.stringify(pick), epoch);
  expect(await AsyncStorage.getItem(key)).toBeNull();
});

it('saves a pick with the default epoch without a wipe', async () => {
  await saveNFTTheme(nftData);
  expect(await loadNFTTheme()).toEqual({
    ...pick,
    timestamp: expect.any(Number),
  });
});

it.each([
  ['legacy', legacy],
  ['minimal', pick],
] as const)('loads a %s wallpaper', async (_, data) => {
  await AsyncStorage.setItem(key, JSON.stringify(data));
  expect((await loadNFTTheme())?.nftData.imageUrl).toBe(nftData.imageUrl);
});

it.each([
  '{',
  'null',
  '42',
  '{}',
  ...['', '   ', 42, undefined].map((imageUrl) =>
    JSON.stringify({ ...legacy, nftData: { ...nftData, imageUrl } })
  ),
  ...[{ id: 1 }, undefined, null, '', NaN].map((contractId) =>
    JSON.stringify({ ...legacy, nftData: { ...nftData, contractId } })
  ),
  ...[{ id: 1 }, [], undefined, ''].map((tokenId) =>
    JSON.stringify({ ...legacy, nftData: { ...nftData, tokenId } })
  ),
])('ignores malformed wallpaper %#', async (raw) => {
  await AsyncStorage.setItem(key, raw);
  await expect(loadNFTTheme()).resolves.toBeNull();
});

it('saves only the pick and its display preferences', async () => {
  await saveNFTTheme(nftData, 'dark', false);
  expect(JSON.parse((await AsyncStorage.getItem(key))!)).toEqual({
    nftData,
    timestamp: expect.any(Number),
    preferredMode: 'dark',
    backgroundImageEnabled: false,
  });
});

it('keeps the background toggle with the stored pick', async () => {
  await AsyncStorage.setItem(key, JSON.stringify(legacy));
  await saveBackgroundImageEnabled(false);
  expect(await AsyncStorage.getItem(key + '_background_enabled')).toBe('false');
  const stored = JSON.parse((await AsyncStorage.getItem(key))!);
  expect(stored).toEqual({ ...legacy, backgroundImageEnabled: false });
});

it('does not write a pick back after a wipe removed it', async () => {
  await AsyncStorage.setItem(key, JSON.stringify(legacy));
  // The next read is the pick; the wipe runs while it is in flight.
  jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async () => {
    const [[, value]] = await AsyncStorage.multiGet([key]);
    openWipeWindow();
    runWipeResets();
    await AsyncStorage.removeItem(key);
    return value;
  });
  try {
    await saveBackgroundImageEnabled(false);
  } finally {
    closeWipeWindow();
  }
  expect(await AsyncStorage.getItem(key)).toBeNull();
});

it('keeps the last of two quick toggles in the stored pick', async () => {
  await AsyncStorage.setItem(key, JSON.stringify(legacy));
  await Promise.all([
    saveBackgroundImageEnabled(false),
    saveBackgroundImageEnabled(true),
  ]);
  expect(await AsyncStorage.getItem(key + '_background_enabled')).toBe('true');
  const stored = JSON.parse((await AsyncStorage.getItem(key))!);
  expect(stored.backgroundImageEnabled).toBe(true);
});

it('never writes an older pick over a newer one saved during a toggle', async () => {
  await AsyncStorage.setItem(key, JSON.stringify(legacy));
  const newer = {
    ...nftData,
    tokenId: '8',
    imageUrl: 'https://example.test/new.png',
  };
  let picking: Promise<void> = Promise.resolve();
  // The toggle's read of the pick; a new pick is saved while it is in flight.
  jest.mocked(AsyncStorage.getItem).mockImplementationOnce(async () => {
    const [[, value]] = await AsyncStorage.multiGet([key]);
    picking = saveNFTTheme(newer, 'light', true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    return value;
  });
  await saveBackgroundImageEnabled(false);
  await picking;
  const stored = JSON.parse((await AsyncStorage.getItem(key))!);
  expect(stored.nftData).toEqual(newer);
});
