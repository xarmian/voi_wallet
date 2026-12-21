import React from 'react';
import {
  DeviceEventEmitter,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { TabBarInsets, useTabBarInset, useTabBarLayout } from '../TabBarInsets';
import { GlassTabBar } from '../GlassTabBar';
import {
  PILL_PADDING,
  TAB_BAR_CONTENT_HEIGHT,
  TAB_LABEL_MAX_FONT_SIZE_MULTIPLIER,
} from '../tabBarGeometry';

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/platform/nativeGlass', () => ({ useNativeGlass: () => false }));
jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);

let mockWidth = 390;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: mockWidth, height: 1366, scale: 2, fontScale: 1 }),
}));

const bottom = 34;
const emit = jest.fn();
const dispatch = jest.fn();
function tabs(index = 0, signer = false) {
  const names = signer
    ? ['Home', 'Settings']
    : ['Home', 'Friends', 'Discover', 'NFTs', 'Settings'];
  const routes = names.map((name) => ({ name, key: name + '-key' }));
  const props = {
    state: { key: 'tabs', routes, index },
    descriptors: Object.fromEntries(
      routes.map(({ name, key }) => [
        key,
        {
          options: {
            tabBarLabel: signer && name === 'Home' ? 'Signer' : name,
            tabBarIcon: ({ focused }: { focused: boolean }) => (
              <Text>{name + (focused ? ' active' : ' inactive')}</Text>
            ),
            ...(name === 'Settings' && {
              tabBarButtonTestID: 'settings-tab',
              tabBarAccessibilityLabel: 'Open settings',
            }),
          },
        },
      ])
    ),
    navigation: { emit, dispatch },
    insets: { bottom, top: 47, left: 0, right: 0 },
  } as unknown as BottomTabBarProps;
  return <GlassTabBar {...props} />;
}

function renderTabs(index = 0, signer = false) {
  return render(tabs(index, signer));
}

beforeEach(() => {
  emit.mockReturnValue({ defaultPrevented: false });
});

it.each([
  { signer: false, labels: ['Home', 'Friends', 'NFTs', 'Settings'] },
  { signer: true, labels: ['Signer', 'Settings'] },
])(
  'caps each tab label at the same size for $labels',
  async ({ signer, labels }) => {
    await renderTabs(0, signer);
    for (const label of labels) {
      expect(screen.getByText(label).props).toMatchObject({
        maxFontSizeMultiplier: 1.3,
        numberOfLines: 1,
        adjustsFontSizeToFit: true,
      });
    }
  }
);

it.each([false, true])(
  'floats over the screen with a continuous selection edge (signer=%s)',
  async (signer) => {
    await renderTabs(0, signer);
    const bar = screen.getByTestId('glass-tab-bar');
    expect(bar).toHaveStyle({
      position: 'absolute',
      bottom: 0,
      backgroundColor: 'transparent',
    });
    const selection = StyleSheet.flatten(
      screen.getByTestId('tab-highlight').props.style
    );
    expect(selection.borderWidth).toBeGreaterThan(0);
    expect(selection.borderTopWidth).toBeUndefined();
    expect(selection.borderTopColor).toBeUndefined();
  }
);

function TabScreen() {
  const height = useTabBarInset();
  const layout = useTabBarLayout();
  return (
    <>
      <View testID="content" style={layout.content()} />
      {height > 0 && tabs()}
    </>
  );
}

afterEach(() => {
  jest.restoreAllMocks();
});

it.each(['android', 'ios'] as const)(
  'keeps the content inset in sync with the tab bar on %s',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
    await render(
      <TabBarInsets bottom={bottom}>
        <TabScreen />
      </TabBarInsets>
    );
    const bar = screen.getByTestId('glass-tab-bar');
    const gap = StyleSheet.flatten(bar.props.style).paddingBottom;
    const height = TAB_BAR_CONTENT_HEIGHT + 2 * PILL_PADDING + gap;
    const contentInset = () =>
      StyleSheet.flatten(screen.getByTestId('content').props.style)
        ?.paddingBottom ?? 0;
    expect(contentInset()).toBe(height);

    const ios = os === 'ios';
    const send = (event: string) =>
      act(async () => {
        DeviceEventEmitter.emit(event, {});
      });
    await send(ios ? 'keyboardDidShow' : 'keyboardWillShow');
    expect(contentInset()).toBe(height);
    expect(screen.getByTestId('glass-tab-bar')).toBe(bar);

    await send(ios ? 'keyboardWillShow' : 'keyboardDidShow');
    expect(contentInset()).toBe(0);
    expect(screen.queryByTestId('glass-tab-bar')).toBeNull();

    await send(ios ? 'keyboardDidHide' : 'keyboardWillHide');
    expect(contentInset()).toBe(0);
    expect(screen.queryByTestId('glass-tab-bar')).toBeNull();

    await send(ios ? 'keyboardWillHide' : 'keyboardDidHide');
    expect(contentInset()).toBe(height);
    expect(screen.getByTestId('glass-tab-bar')).toBeTruthy();
  }
);

it.each(['android', 'ios'] as const)(
  'starts without a bar when the keyboard is already visible on %s',
  async (os) => {
    jest.replaceProperty(Platform, 'OS', os);
    jest.spyOn(Keyboard, 'isVisible').mockReturnValue(true);
    await render(
      <TabBarInsets bottom={bottom}>
        <TabScreen />
      </TabBarInsets>
    );
    expect(screen.queryByTestId('glass-tab-bar')).toBeNull();
    expect(screen.getByTestId('content').props.style).toBeUndefined();
  }
);

it('fits the enlarged label below a 24-point icon', () => {
  const lineHeight = 11 * TAB_LABEL_MAX_FONT_SIZE_MULTIPLIER * 1.25;
  expect(lineHeight).toBeLessThanOrEqual(
    TAB_BAR_CONTENT_HEIGHT - 24 - 2 * PILL_PADDING
  );
});

it('renders the route icons and labels with only the focused tab selected', async () => {
  await renderTabs(1);
  expect(
    screen
      .getAllByRole('tab')
      .map((tab) => tab.props.accessibilityState.selected)
  ).toEqual([false, true, false, false]);
  expect(screen.getByText('Friends active')).toBeTruthy();
  expect(screen.getByText('Home inactive')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Open settings' })).toBe(
    screen.getByTestId('settings-tab')
  );
});

it('prevents browser navigation and dispatches a targeted navigation action after tabPress', async () => {
  await renderTabs();
  const preventDefault = jest.fn();
  await fireEvent.press(screen.getByRole('tab', { name: 'Friends' }), {
    preventDefault,
  });
  expect(preventDefault).toHaveBeenCalled();
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'tabPress',
      target: 'Friends-key',
      canPreventDefault: true,
    })
  );
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'NAVIGATE',
      target: 'tabs',
      payload: expect.objectContaining({ name: 'Friends' }),
    })
  );
});

it('honors a prevented tab press', async () => {
  await renderTabs();
  emit.mockReturnValue({ defaultPrevented: true });
  await fireEvent.press(screen.getByText('Settings'));
  expect(emit).toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});

it('still emits a repeated press on the focused Settings tab', async () => {
  await renderTabs(4);
  await fireEvent.press(screen.getByText('Settings'));
  expect(emit).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'tabPress',
      target: 'Settings-key',
      data: { behavior: { scrollToTop: true, popToTop: true } },
    })
  );
  expect(dispatch).not.toHaveBeenCalled();
});

it('emits a long press without navigating', async () => {
  await renderTabs();
  await fireEvent(screen.getByText('Friends'), 'longPress');
  expect(emit).toHaveBeenCalledWith({
    type: 'tabLongPress',
    target: 'Friends-key',
  });
  expect(dispatch).not.toHaveBeenCalled();
});

it('reserves the compass slot without a button or highlight for Discover', async () => {
  await renderTabs(2);
  expect(screen.getByTestId('discover-spacer')).toHaveStyle({ width: 53 });
  expect(screen.queryByRole('tab', { name: 'Discover' })).toBeNull();
  expect(screen.queryByTestId('tab-highlight')).toBeNull();
});

it('shows just the two labeled signer tabs', async () => {
  await renderTabs(0, true);
  expect(screen.getAllByRole('tab')).toHaveLength(2);
  expect(screen.getByRole('tab', { name: 'Signer' })).toBeTruthy();
  expect(screen.getByText('Settings')).toBeTruthy();
  expect(screen.queryByTestId('discover-spacer')).toBeNull();
});

it('moves one highlight from the initial slot to the measured position and width', async () => {
  const { rerender } = await renderTabs();
  expect(screen.getByTestId('tab-highlight')).toHaveStyle({
    left: 0,
    right: 0,
  });
  await fireEvent(screen.getByRole('tab', { name: 'Home' }), 'layout', {
    nativeEvent: { layout: { x: 0, width: 70 } },
  });
  await fireEvent(screen.getByRole('tab', { name: 'Friends' }), 'layout', {
    nativeEvent: { layout: { x: 70, width: 71 } },
  });
  expect(screen.getByTestId('tab-highlight')).toHaveStyle({
    width: 70,
    transform: [{ translateX: 0 }],
  });
  await rerender(tabs(1));
  expect(screen.getByTestId('tab-highlight')).toHaveStyle({
    width: 71,
    transform: [{ translateX: 70 }],
  });
});

describe('highlightMove', () => {
  it('jumps straight to the new slot when motion is reduced', () => {
    const { highlightMove } = require('../GlassTabBar');
    expect(highlightMove(120, null)).toBe(120);
  });
});

it.each([1032, 390])(
  'centers the floating pill at %i points',
  async (width) => {
    mockWidth = width;
    await renderTabs();
    const bar = screen.getByTestId('glass-tab-bar');
    expect(bar.props.pointerEvents).toBe('box-none');
    expect(bar).toHaveStyle({ left: 0, right: 0, paddingHorizontal: 14 });
    const pill = bar.props.children;
    expect(StyleSheet.flatten(pill.props.style)).toMatchObject({
      width: '100%',
      maxWidth: 640,
      alignSelf: 'center',
    });
    expect(screen.getByTestId('discover-spacer')).toBeTruthy();
  }
);
