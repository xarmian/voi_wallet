import React, { useCallback, useState } from 'react';
import { StatusBar } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useCoverPaused } from '@/hooks/useCoverPaused';

/**
 * A light clock and battery over a black camera view. Only while that view is
 * in front: the lock screen and a screen opened from it use the theme's style.
 */
export function CameraStatusBar() {
  const covered = useCoverPaused();
  const [focused, setFocused] = useState(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );
  if (covered || !focused) return null;
  return <StatusBar barStyle="light-content" animated />;
}
