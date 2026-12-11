import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import { NavigationContext } from '@react-navigation/native';
import { isCovered } from '@/utils/lockCover';
import { useCoverPaused } from './useCoverPaused';

/** Whether the screen this is on is focused; true outside a navigator. */
function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!navigation) return () => {};
      const removeFocus = navigation.addListener('focus', listener);
      const removeBlur = navigation.addListener('blur', listener);
      return () => {
        removeFocus();
        removeBlur();
      };
    },
    [navigation]
  );
  const isFocused = () => navigation?.isFocused() ?? true;
  return useSyncExternalStore(subscribe, isFocused, isFocused);
}

/**
 * Has VoiceOver speak a status message that appears by itself. iOS has no live
 * regions; on Android the caller's live region speaks, so this does nothing.
 *
 * Each message is spoken once: again only when its text or `occurrence`
 * changes, or when it comes back after null. Inside a navigator a message waits
 * until its screen is focused and the lock cover is down, because screens stay
 * mounted behind the cover and what they show must not be read aloud.
 */
export function useStatusAnnouncement(
  message: string | null,
  occurrence = 0
): void {
  const inNavigator = useContext(NavigationContext) !== undefined;
  const focused = useScreenFocused();
  const covered = useCoverPaused();
  const shown = !inNavigator || (focused && !covered);
  const spoken = useRef<{ message: string; occurrence: number } | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    if (message === null) {
      spoken.current = null;
      return;
    }
    const last = spoken.current;
    if (!shown || (last?.message === message && last.occurrence === occurrence))
      return;
    // The cover can go up in the commit this effect belongs to, after `shown`
    // was read. Lifting it runs this again.
    if (inNavigator && isCovered()) return;
    spoken.current = { message, occurrence };
    AccessibilityInfo.announceForAccessibilityWithOptions(message, {
      queue: true,
    });
  }, [message, occurrence, shown, inNavigator]);
}
