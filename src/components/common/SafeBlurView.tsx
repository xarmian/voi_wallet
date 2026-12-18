import React, { createContext, forwardRef, useContext } from 'react';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { BlurView, type BlurViewProps } from 'expo-blur';

type SafeBlurViewProps = ViewProps & {
  blur?: boolean;
  /** Never mount a native blur view, on any platform (recycled list rows). */
  disabled?: boolean;
  intensity?: number;
  tint?: 'light' | 'dark' | 'default';
};

export const BackdropTarget =
  createContext<BlurViewProps['blurTarget']>(undefined);

export const isBlurViewAvailable = () =>
  Platform.OS === 'ios' ||
  (Platform.OS === 'android' && Platform.Version >= 31);

export function useBlurMounted({
  blur = false,
  disabled = false,
}: Pick<SafeBlurViewProps, 'blur' | 'disabled'>) {
  const target = useContext(BackdropTarget);
  const android = Platform.OS === 'android';
  return (
    !disabled &&
    isBlurViewAvailable() &&
    (!android || (blur && target !== undefined))
  );
}

// Only large surfaces opt into Android blur. Recycled list rows use the fill alone.
export const SafeBlurView = forwardRef<
  React.ComponentRef<typeof View>,
  SafeBlurViewProps
>(
  (
    {
      blur = false,
      disabled = false,
      intensity = 10,
      tint = 'light',
      children,
      ...props
    },
    ref
  ) => {
    const target = useContext(BackdropTarget);
    const mounted = useBlurMounted({ blur, disabled });
    const android = Platform.OS === 'android';
    return (
      <View ref={ref} {...props}>
        {mounted && (
          <BlurView
            style={StyleSheet.absoluteFill}
            intensity={intensity}
            tint={tint}
            blurMethod={android ? 'dimezisBlurViewSdk31Plus' : undefined}
            blurTarget={android ? target : undefined}
          />
        )}
        {children}
      </View>
    );
  }
);
SafeBlurView.displayName = 'SafeBlurView';
