import React from 'react';
import { View, type ViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { columnStyle } from '@/constants/layout';

export function ContentColumn({ style, ...props }: ViewProps) {
  return <View {...props} style={[{ flex: 1 }, columnStyle, style]} />;
}

export function ColumnSafeArea({
  children,
  ...props
}: React.ComponentProps<typeof SafeAreaView>) {
  return (
    <SafeAreaView {...props}>
      <ContentColumn>{children}</ContentColumn>
    </SafeAreaView>
  );
}
