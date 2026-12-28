import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useIsFocused } from '@react-navigation/native';

/** True while the screen is focused and the app is in the foreground. */
export function useScreenActive(): boolean {
  const focused = useIsFocused();
  const [appState, setAppState] = useState(AppState.currentState);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', setAppState);
    return () => subscription.remove();
  }, []);

  // Only a known background or inactive state counts as away: the launch
  // state can read as unknown until the first change event arrives.
  const away = appState === 'background' || appState === 'inactive';
  return focused && !away;
}
