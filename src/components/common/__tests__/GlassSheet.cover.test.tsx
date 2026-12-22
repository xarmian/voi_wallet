import React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';
import { GlassSheet } from '../GlassSheet';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').darkTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ bottom: 34, top: 47 }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);
jest.mock('@/platform/nativeGlass', () => ({
  useNativeGlass: () => false,
  NativeGlassView: 'NativeGlassView',
}));
jest.mock('../GlassSurface', () => ({ GlassSurface: 'GlassSurface' }));

const cover = (next: boolean) => act(async () => setCovered(next));
const onClose = jest.fn();
const sheet = (visible: boolean) => (
  <GlassSheet visible={visible} title="Filter" onClose={onClose}>
    <Text>Options</Text>
  </GlassSheet>
);

beforeEach(() => resetCoverForTests());
afterEach(() => resetCoverForTests());

it('is hidden while covered and back after', async () => {
  await render(sheet(true));
  expect(screen.getByText('Options')).toBeTruthy();
  await cover(true);
  expect(screen.queryByText('Filter')).toBeNull();
  expect(screen.queryByText('Options')).toBeNull();
  await cover(false);
  expect(screen.getByText('Filter')).toBeTruthy();
  expect(screen.getByText('Options')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

it('does not come back when it was closed while covered', async () => {
  const { rerender } = await render(sheet(true));
  await cover(true);
  expect(screen.queryByText('Options')).toBeNull();
  await rerender(sheet(false));
  await cover(false);
  expect(screen.queryByText('Filter')).toBeNull();
  expect(screen.queryByText('Options')).toBeNull();
});
