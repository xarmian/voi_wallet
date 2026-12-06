import { useCallback } from 'react';
import { StackActions, useNavigation } from '@react-navigation/native';

/** The navigation calls leaving a screen needs. */
export interface LeavableNavigation {
  canGoBack(): boolean;
  goBack(): void;
  dispatch(action: ReturnType<typeof StackActions.replace>): void;
}

/**
 * Leave the current screen: back when there is a screen to return to. A link
 * pushes its screen over the root, so there normally is one (Main) and leaving
 * goes back to it. Replacing with Home is only a guard for a screen with
 * nothing behind it: navigating to Home there would push Home above it and
 * keep the screen, a request the person just left, one back gesture away.
 */
export function leaveRoute(navigation: LeavableNavigation): void {
  if (navigation.canGoBack()) {
    navigation.goBack();
  } else {
    navigation.dispatch(StackActions.replace('Main', { screen: 'Home' }));
  }
}

/** leaveRoute bound to the screen's own navigation. */
export function useLeaveRoute(): () => void {
  const navigation = useNavigation<LeavableNavigation>();
  return useCallback(() => leaveRoute(navigation), [navigation]);
}
