/**
 * TASK-469: the picked NFT names a token the previous wallet owned. A theme
 * load or an NFT pick that began before or during a wipe does not show it (or
 * save it) after the wipe's reset.
 */
import React, { useEffect } from 'react';
import { act, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type * as themeStorage from '@/services/theme/themeStorage';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockSaveBackground = jest.fn(async () => {});
const mockLoadNFTTheme = jest.fn();
type SaveArgs = Parameters<typeof themeStorage.saveNFTTheme>;
const mockSaveNFTTheme = jest.fn<Promise<void>, SaveArgs>(async () => {});
jest.mock('@/services/theme/themeStorage', () => ({
  ...jest.requireActual('@/services/theme/themeStorage'),
  loadNFTTheme: () => mockLoadNFTTheme(),
  saveNFTTheme: (...args: SaveArgs) => mockSaveNFTTheme(...args),
  loadNFTThemeEnabled: jest.fn(async () => true),
  saveNFTThemeEnabled: jest.fn(async () => {}),
  loadBackgroundImageEnabled: jest.fn(async () => true),
  saveBackgroundImageEnabled: () => mockSaveBackground(),
  loadOverlayIntensity: jest.fn(async () => 0.5),
  saveOverlayIntensity: jest.fn(async () => {}),
  clearNFTTheme: jest.fn(async () => {}),
}));
import { key, legacy } from '@/services/theme/__tests__/wallpaperFixtures';
import { ThemeProvider, useTheme } from '../ThemeContext';
import {
  closeWipeWindow,
  openWipeWindow,
  runWipeResets,
} from '@/services/wipe/gate';

const NFT = { contractId: 1, tokenId: '7', imageUrl: 'https://x/nft.png' };
const STORED = { ...legacy, nftData: NFT };
let context: ReturnType<typeof useTheme> | undefined;
const seeContext = (value: ReturnType<typeof useTheme>) => {
  context = value;
};
function Probe({ onContext }: { onContext: typeof seeContext }) {
  const value = useTheme();
  useEffect(() => {
    onContext(value);
  });
  return null;
}
const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
};

beforeEach(() => {
  context = undefined;
  mockLoadNFTTheme.mockReset();
  mockSaveNFTTheme.mockClear();
  mockSaveBackground.mockClear();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  closeWipeWindow();
  jest.restoreAllMocks();
});

test('a theme load in flight when the wipe resets does not show the picked NFT', async () => {
  let finishLoad: (value: unknown) => void = () => {};
  mockLoadNFTTheme.mockImplementationOnce(
    () => new Promise((resolve) => (finishLoad = resolve))
  );
  const view = await render(
    <ThemeProvider>
      <Probe onContext={seeContext} />
    </ThemeProvider>
  );
  await flush();
  await act(async () => {
    runWipeResets();
  });
  finishLoad(STORED);
  await flush();
  expect(context?.nftThemeData).toBeNull();
  await view.unmount();
});

test('with no wipe the same load shows the picked NFT', async () => {
  mockLoadNFTTheme.mockResolvedValueOnce(STORED);
  const view = await render(
    <ThemeProvider>
      <Probe onContext={seeContext} />
    </ThemeProvider>
  );
  await flush();
  expect(context?.nftThemeData).toEqual(NFT);
  await view.unmount();
});

test('an NFT pick that started before the wipe is neither saved nor shown', async () => {
  mockLoadNFTTheme.mockResolvedValue(null);
  const view = await render(
    <ThemeProvider>
      <Probe onContext={seeContext} />
    </ThemeProvider>
  );
  await flush();
  let finishPreference: () => void = () => {};
  mockSaveBackground.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finishPreference = resolve))
  );
  let picking: Promise<void> | undefined;
  await act(async () => {
    picking = context?.setNFTTheme(NFT);
  });
  openWipeWindow();
  await act(async () => {
    runWipeResets();
  });
  finishPreference();
  await act(async () => {
    await picking;
  });
  expect(mockSaveNFTTheme).not.toHaveBeenCalled();
  expect(context?.nftThemeData).toBeNull();
  await view.unmount();
});

test('a wipe skips a context pick waiting behind another pick write', async () => {
  mockLoadNFTTheme.mockResolvedValue(null);
  const view = await render(
    <ThemeProvider>
      <Probe onContext={seeContext} />
    </ThemeProvider>
  );
  await flush();
  const { saveNFTTheme } = jest.requireActual<typeof themeStorage>(
    '@/services/theme/themeStorage'
  );
  mockSaveNFTTheme.mockImplementationOnce(saveNFTTheme);
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  jest.mocked(AsyncStorage.setItem).mockReturnValueOnce(hold);
  await act(async () => {
    const first = saveNFTTheme(legacy.nftData);
    const picking = context?.setNFTTheme(NFT);
    await Promise.resolve();
    expect(mockSaveNFTTheme).toHaveBeenCalledTimes(1);
    runWipeResets();
    await AsyncStorage.removeItem(key);
    release();
    await Promise.all([first, picking]);
  });
  expect(await AsyncStorage.getItem(key)).toBeNull();
  expect(context?.nftThemeData).toBeNull();
  await view.unmount();
});

test('a save finishing after a wipe cannot put the pick back in memory', async () => {
  mockLoadNFTTheme.mockResolvedValue(null);
  const view = await render(
    <ThemeProvider>
      <Probe onContext={seeContext} />
    </ThemeProvider>
  );
  await flush();
  let finishSave: () => void = () => {};
  mockSaveNFTTheme.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      })
  );
  await act(async () => {
    const picking = context?.setNFTTheme(NFT);
    await Promise.resolve();
    expect(mockSaveNFTTheme).toHaveBeenCalledTimes(1);
    openWipeWindow();
    runWipeResets();
    finishSave();
    await picking;
  });
  expect(context?.nftThemeData).toBeNull();
  await view.unmount();
});
