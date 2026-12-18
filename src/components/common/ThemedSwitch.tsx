import React from 'react';
import { Switch, type SwitchProps } from 'react-native';
import { useTheme } from '@/contexts/ThemeContext';

export function ThemedSwitch({
  trackColor,
  ios_backgroundColor,
  thumbColor,
  ...props
}: SwitchProps) {
  const {
    theme: { colors },
  } = useTheme();
  return (
    <Switch
      {...props}
      trackColor={{
        false: trackColor?.false ?? colors.switchTrackOff,
        true: trackColor?.true ?? colors.primary,
      }}
      ios_backgroundColor={ios_backgroundColor ?? colors.switchTrackOff}
      thumbColor={thumbColor ?? colors.buttonText}
    />
  );
}
