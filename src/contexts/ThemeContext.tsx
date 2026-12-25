import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  ReactNode,
  useCallback,
  useMemo,
} from 'react';
import { Appearance, ColorSchemeName } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Theme, ThemeMode, lightTheme, darkTheme } from '../constants/themes';
import {
  loadNFTTheme,
  saveNFTTheme,
  loadNFTThemeEnabled,
  saveNFTThemeEnabled,
  hasWallpaperImage,
  loadBackgroundImageEnabled,
  saveBackgroundImageEnabled,
  loadOverlayIntensity,
  saveOverlayIntensity,
  clearNFTTheme as clearNFTThemeStorage,
  type NFTThemeData,
} from '../services/theme/themeStorage';
import {
  registerWipeReset,
  wipeEpoch,
  wipedSince,
} from '../services/wipe/gate';

interface ThemeContextType {
  theme: Theme;
  themeMode: ThemeMode;
  // The setters reject when the choice can't be saved, except for
  // setNFTOverlayIntensity: a slider calls that one at every step.
  setThemeMode: (mode: ThemeMode) => Promise<void>;
  isDark: boolean;
  nftThemeData: NFTThemeData | null;
  nftThemeEnabled: boolean;
  nftBackgroundEnabled: boolean;
  nftOverlayIntensity: number;
  setNFTThemeEnabled: (enabled: boolean) => Promise<void>;
  setNFTBackgroundEnabled: (enabled: boolean) => Promise<void>;
  setNFTOverlayIntensity: (intensity: number) => Promise<void>;
  setNFTTheme: (nftData: NFTThemeData) => Promise<void>;
  clearNFTTheme: () => Promise<void>;
  reloadTheme: () => Promise<void>;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const THEME_STORAGE_KEY = '@voi_wallet_theme_mode';

interface ThemeProviderProps {
  children: ReactNode;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({ children }) => {
  const [themeMode, setThemeModeState] = useState<ThemeMode>('system');
  // Appearance.getColorScheme() and the change listener return
  // `ColorSchemeName | null`; RN 0.88's ColorSchemeName no longer includes null.
  const [systemColorScheme, setSystemColorScheme] =
    useState<ColorSchemeName | null>(Appearance.getColorScheme());
  const [nftThemeEnabled, setNftThemeEnabledState] = useState<boolean>(false);
  const [nftBackgroundEnabled, setNftBackgroundEnabledState] =
    useState<boolean>(true);
  const [nftOverlayIntensity, setNftOverlayIntensityState] =
    useState<number>(0.5);
  const [nftThemeData, setNftThemeDataState] = useState<NFTThemeData | null>(
    null
  );
  const isDark =
    (themeMode === 'system' ? systemColorScheme : themeMode) === 'dark';
  const baseTheme = isDark ? darkTheme : lightTheme;
  const backgroundImageUrl =
    nftThemeEnabled && nftBackgroundEnabled
      ? nftThemeData?.imageUrl
      : undefined;
  const theme = useMemo(
    () =>
      backgroundImageUrl ? { ...baseTheme, backgroundImageUrl } : baseTheme,
    [baseTheme, backgroundImageUrl]
  );

  const setThemeMode = async (mode: ThemeMode) => {
    try {
      await AsyncStorage.setItem(THEME_STORAGE_KEY, mode);
      setThemeModeState(mode);
    } catch (error) {
      console.error('Failed to save theme mode:', error);
      throw error;
    }
  };

  const setNFTThemeEnabled = async (enabled: boolean) => {
    try {
      await saveNFTThemeEnabled(enabled);
      setNftThemeEnabledState(enabled);
    } catch (error) {
      console.error('Failed to save NFT theme enabled state:', error);
      throw error;
    }
  };

  const setNFTBackgroundEnabled = async (enabled: boolean) => {
    try {
      await saveBackgroundImageEnabled(enabled);
      setNftBackgroundEnabledState(enabled);
    } catch (error) {
      console.error('Failed to save background image enabled state:', error);
      throw error;
    }
  };

  const setNFTOverlayIntensity = async (intensity: number) => {
    try {
      await saveOverlayIntensity(intensity);
      setNftOverlayIntensityState(intensity);
    } catch (error) {
      console.error('Failed to save overlay intensity:', error);
    }
  };

  const setNFTTheme = async (nftData: NFTThemeData) => {
    // TASK-469: a pick begun before or during a wipe names the previous
    // wallet's token; it must not be saved or shown after the wipe.
    const epoch = wipeEpoch();
    if (!hasWallpaperImage(nftData)) {
      throw new Error('NFT image URL is required');
    }

    if (wipedSince(epoch)) return;
    await saveBackgroundImageEnabled(true, epoch);
    if (wipedSince(epoch)) return;
    await saveNFTTheme(nftData, baseTheme.mode, true, epoch);
    if (wipedSince(epoch)) return;
    setNftThemeDataState(nftData);
    setNftBackgroundEnabledState(true);
    await setNFTThemeEnabled(true);
  };

  const clearNFTTheme = async () => {
    try {
      await clearNFTThemeStorage();
      await saveNFTThemeEnabled(false);

      setNftThemeDataState(null);
      setNftBackgroundEnabledState(true);
      setNftThemeEnabledState(false);
    } catch (error) {
      console.error('Failed to clear NFT theme:', error);
      throw error;
    }
  };

  const loadThemeData = useCallback(async () => {
    // TASK-469: a load begun before or during a wipe may read the picked NFT
    // the wipe removes; it must not show it after the reset. The kept
    // preferences (mode, toggles) still load.
    const epoch = wipeEpoch();
    try {
      const [savedMode, stored, enabled, intensity] = await Promise.all([
        AsyncStorage.getItem(THEME_STORAGE_KEY),
        loadNFTTheme(),
        loadNFTThemeEnabled(),
        loadOverlayIntensity(),
      ]);
      const background = await loadBackgroundImageEnabled(
        stored?.backgroundImageEnabled
      );
      let mode: ThemeMode =
        savedMode === 'light' || savedMode === 'dark' ? savedMode : 'system';
      let showNFT = enabled;
      if (savedMode === 'nft') {
        const migrate = stored && !wipedSince(epoch);
        if (migrate) {
          mode = stored.preferredMode === 'dark' ? 'dark' : 'light';
          await saveNFTThemeEnabled(true);
          showNFT = true;
        }
        await AsyncStorage.setItem(THEME_STORAGE_KEY, mode);
      }

      setThemeModeState(mode);
      setNftThemeEnabledState(showNFT);
      setNftBackgroundEnabledState(background);
      setNftOverlayIntensityState(intensity);
      setNftThemeDataState(
        wipedSince(epoch) ? null : (stored?.nftData ?? null)
      );
    } catch (error) {
      console.error('Failed to load theme data:', error);
    }
  }, []);

  useEffect(() => {
    loadThemeData();
  }, [loadThemeData]);

  // TASK-469: a wipe removes the picked NFT (it names a token the previous
  // wallet owned). Drop it from memory too; with no pick the base theme shows,
  // whatever the kept toggles say.
  useEffect(
    () =>
      registerWipeReset('nft-theme', () => {
        setNftThemeDataState(null);
      }),
    []
  );

  useEffect(() => {
    const subscription = Appearance.addChangeListener(({ colorScheme }) => {
      setSystemColorScheme(colorScheme);
    });

    return () => subscription?.remove();
  }, []);

  const contextValue: ThemeContextType = {
    theme,
    themeMode,
    setThemeMode,
    isDark,
    nftThemeData,
    nftThemeEnabled,
    nftBackgroundEnabled,
    nftOverlayIntensity,
    setNFTThemeEnabled,
    setNFTBackgroundEnabled,
    setNFTOverlayIntensity,
    setNFTTheme,
    clearNFTTheme,
    reloadTheme: loadThemeData,
  };

  return (
    <ThemeContext.Provider value={contextValue}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = (): ThemeContextType => {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    console.warn(
      'useTheme: ThemeProvider context not available, returning default theme'
    );
    // Return a default theme to prevent crashes
    return {
      theme: lightTheme,
      themeMode: 'light',
      setThemeMode: async () => {},
      isDark: false,
      nftThemeData: null,
      nftThemeEnabled: false,
      nftBackgroundEnabled: true,
      nftOverlayIntensity: 0.5,
      setNFTThemeEnabled: async () => {},
      setNFTBackgroundEnabled: async () => {},
      setNFTOverlayIntensity: async () => {},
      setNFTTheme: async () => {},
      clearNFTTheme: async () => {},
      reloadTheme: async () => {},
    };
  }
  return context;
};
