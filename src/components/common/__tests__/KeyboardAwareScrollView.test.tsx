import React from 'react';
import { DeviceEventEmitter, Platform, Text, TextInput } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { TabBarInsets } from '@/components/navigation/TabBarInsets';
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

describe.each(['ios', 'android'] as const)('footer on %s', (os) => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', os);
  });

  function pinned(
    props: Partial<React.ComponentProps<typeof KeyboardAwareScrollView>> = {}
  ) {
    return render(
      <TabBarInsets bottom={34}>
        <KeyboardAwareScrollView
          inTabScreen
          testID="form"
          footer={<Text>Submit</Text>}
          footerTestID="f"
          footerStyle={{ paddingTop: 8 }}
          {...props}
        >
          <Text>Field</Text>
        </KeyboardAwareScrollView>
      </TabBarInsets>
    );
  }

  it('puts the footer and tab spacer immediately after the scroll', async () => {
    const view = await pinned();
    const scroll = view.getByTestId('form');
    const footer = view.getByTestId('f');
    const spacer = view.getByTestId('tab-keyboard-spacer');
    const submit = view.getByText('Submit');
    expect(scroll).not.toContainElement(submit);
    expect(footer).toContainElement(submit);
    expect(footer).toHaveStyle({ paddingTop: 8 });
    expect(view.root!.children).toEqual([scroll, footer, spacer]);
    expect(spacer).toHaveStyle({ height: 110 });
  });

  it('compensates for the keyboard once around the scroll and footer', async () => {
    const view = await pinned();
    const frame = view.root!;
    const ios = os === 'ios';
    await fireEvent(frame, 'layout', {
      persist: jest.fn(),
      nativeEvent: { layout: { x: 0, y: 100, width: 400, height: 700 } },
    });
    await act(async () => {
      DeviceEventEmitter.emit(ios ? 'keyboardWillShow' : 'keyboardDidShow', {
        endCoordinates: { screenY: 480, height: ios ? 320 : 286 },
      });
    });
    try {
      const scroll = view.getByTestId('form');
      if (ios) {
        expect(frame).toHaveStyle({ paddingBottom: 320 });
        expect(scroll.props.contentInset).toEqual({ bottom: 0 });
      } else {
        expect(frame).toHaveStyle({ height: 380, flex: 0 });
        expect(scroll.props.enableOnAndroid).toBe(false);
      }
      expect(frame).toContainElement(view.getByTestId('f'));
      expect(view.getByTestId('tab-keyboard-spacer')).toHaveStyle({
        height: 0,
      });
    } finally {
      await act(async () => {
        DeviceEventEmitter.emit(
          ios ? 'keyboardWillHide' : 'keyboardDidHide',
          {}
        );
      });
    }
  });

  it('adds the measured footer to the platform extra height', async () => {
    const view = await pinned();
    await fireEvent(view.getByTestId('f'), 'layout', {
      nativeEvent: { layout: { height: 72 } },
    });
    expect(view.getByTestId('form').props.extraHeight).toBe(
      os === 'ios' ? 92 : 102
    );
  });

  it('rounds the footer height and honors caller overrides', async () => {
    const view = await pinned({ extraHeight: 0, contentInset: { bottom: 12 } });
    await fireEvent(view.getByTestId('f'), 'layout', {
      nativeEvent: { layout: { height: 71.8 } },
    });
    expect(view.getByTestId('form').props).toMatchObject({
      extraHeight: 72,
      contentInset: { bottom: 12 },
    });
  });

  it('leaves the action last in the scroll outside tabs', async () => {
    const view = await render(
      <KeyboardAwareScrollView
        testID="form"
        footer={<Text>Submit</Text>}
        footerTestID="f"
      >
        <Text>Field</Text>
      </KeyboardAwareScrollView>
    );
    const scroll = view.getByTestId('form');
    const submit = view.getByText('Submit');
    expect(view.root).toBe(scroll);
    expect(scroll).toContainElement(submit);
    expect(view.getByText('Field').parent!.children.at(-1)).toBe(submit);
    expect(view.queryByTestId('f')).toBeNull();
    expect(view.queryByTestId('tab-keyboard-spacer')).toBeNull();
    expect(scroll.props.contentInset).toBeUndefined();
  });
});
