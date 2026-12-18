import React from 'react';
import { DeviceEventEmitter, Platform, TextInput } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import KeyboardAwareScrollView from '../KeyboardAwareScrollView';

jest.mock('@/hooks/useThemedStyles', () => ({ useThemeColors: () => ({}) }));
jest.mock('react-native-keyboard-aware-scroll-view', () => ({
  KeyboardAwareScrollView: require('react-native').ScrollView,
}));

afterEach(() => jest.restoreAllMocks());

it('bounds the Android tab scroll viewport at the keyboard even for the last field', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const view = await render(
    <KeyboardAwareScrollView inTabScreen testID="form">
      <TextInput placeholder="Notes" />
    </KeyboardAwareScrollView>
  );
  // The top inset and header occupy the first 100 points of an 800-point screen.
  const frame = view.root!;
  await fireEvent(frame, 'layout', {
    persist: jest.fn(),
    nativeEvent: { layout: { x: 0, y: 100, width: 400, height: 700 } },
  });
  await act(async () => {
    DeviceEventEmitter.emit('keyboardDidShow', {
      endCoordinates: { screenY: 480, height: 286 },
    });
  });
  try {
    expect(frame).toHaveStyle({ height: 380, flex: 0 });
    expect(view.getByTestId('form').props.enableOnAndroid).toBe(false);
    expect(view.getByPlaceholderText('Notes')).toBeTruthy();
  } finally {
    await act(async () => {
      DeviceEventEmitter.emit('keyboardDidHide', {});
    });
  }
  expect(frame).toHaveStyle({ flex: 1 });
});

it.each([
  ['ios', true],
  ['ios', false],
  ['android', false],
] as const)(
  'preserves library scrolling on %s with inTabScreen=%s',
  async (os, inTabScreen) => {
    jest.replaceProperty(Platform, 'OS', os);
    const view = await render(
      <KeyboardAwareScrollView inTabScreen={inTabScreen} testID="form" />
    );
    const scroll = view.getByTestId('form');
    expect(view.root).toBe(scroll);
    expect(scroll.props.enableOnAndroid).toBe(true);
  }
);
