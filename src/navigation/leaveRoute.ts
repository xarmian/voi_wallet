import { useCallback } from 'react';
import { StackActions, useNavigation } from '@react-navigation/native';

/** The navigation calls leaving a screen needs. */
export interface LeavableNavigation {
  canGoBack(): boolean;
  goBack(): void;
  dispatch(action: ReturnType<typeof StackActions.replace>): void;
}

/**
 * Leave the current screen: back when there is a screen to return to.
 * Otherwise the screen is the only route (a link opens some screens in place
 * of Main), so it is replaced by Home. Navigating to Home instead would push
 * Home above it and keep the screen, a request the person just left, one
 * back gesture away.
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
