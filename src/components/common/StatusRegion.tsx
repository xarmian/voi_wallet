import React from 'react';
import { View, type ViewProps } from 'react-native';
import { useStatusAnnouncement } from '@/hooks/useStatusAnnouncement';

interface StatusRegionProps {
  /** What `children` say, or null while they show nothing. */
  message: string | null;
  /** Changes when the same message is a new event. */
  occurrence?: number;
  style?: ViewProps['style'];
  children?: React.ReactNode;
}

/**
 * Wraps a notice that appears by itself, so a screen reader says it. Keep it
 * mounted while the notice is hidden: Android speaks changes inside a live
 * region that is already there.
 */
export function StatusRegion({
  message,
  occurrence,
  style,
  children,
}: StatusRegionProps) {
  useStatusAnnouncement(message, occurrence);
  return (
    // A live region alone does not keep Android from flattening the View.
    <View accessibilityLiveRegion="polite" collapsable={false} style={style}>
      {children}
    </View>
  );
}
