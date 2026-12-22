import React from 'react';
import { KeyboardAvoidingView, Platform, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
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
let mockNative = false;
jest.mock('@/platform/nativeGlass', () => ({
  useNativeGlass: () => mockNative,
  NativeGlassView: 'NativeGlassView',
}));
jest.mock('../GlassSurface', () => ({ GlassSurface: 'GlassSurface' }));

const onClose = jest.fn();
const sheet = (visible = true, closeAccessibilityLabel?: string) => (
  <GlassSheet
    visible={visible}
    title="Filter"
    testID="sheet"
    onClose={onClose}
    closeAccessibilityLabel={closeAccessibilityLabel}
  >
    <Text>Options</Text>
  </GlassSheet>
);
beforeEach(() => {
  mockNative = false;
});

it('does not mount a hidden sheet', async () => {
  await render(sheet(false));
  expect(screen.queryByText('Filter')).toBeNull();
  expect(screen.queryByText('Options')).toBeNull();
});

it('renders the grabber, title, content and labeled modal container', async () => {
  await render(sheet());
  expect(screen.getByText('Filter')).toBeTruthy();
  expect(screen.getByText('Options')).toBeTruthy();
  expect(screen.getByTestId('sheet-grabber')).toHaveStyle({
    width: 38,
    height: 5,
  });
  expect(screen.getByTestId('sheet')).toHaveStyle({
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  });
  expect(screen.getByTestId('sheet').props).toMatchObject({
    accessibilityViewIsModal: true,
    accessibilityLabel: 'Filter',
  });
});

describe('keyboard avoidance', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['ios', 'padding'],
    ['android', 'height'],
  ] as const)('uses the full-screen container on %s', async (os, behavior) => {
    jest.replaceProperty(Platform, 'OS', os);
    const view = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    await render(
      <GlassSheet visible title="Filter" onClose={onClose} keyboardAvoiding>
        <Text>Options</Text>
      </GlassSheet>
    );
    expect(view.mock.contexts.at(-1)).toMatchObject({
      props: { behavior, style: { flex: 1, justifyContent: 'flex-end' } },
    });
  });

  it('omits the keyboard avoiding view by default', async () => {
    const view = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
    await render(sheet());
    expect(view).not.toHaveBeenCalled();
  });
});

it('requests a close for the close button and scrim', async () => {
  await render(sheet());
  await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledTimes(1);
  await fireEvent.press(
    screen.getByTestId('sheet-scrim', { includeHiddenElements: true })
  );
  expect(onClose).toHaveBeenCalledTimes(2);
});

it('uses a custom close label', async () => {
  await render(sheet(true, 'Dismiss filters'));
  expect(screen.getByRole('button', { name: 'Dismiss filters' })).toBeTruthy();
});

it('renders level three glass without Android blur by default', async () => {
  const { container } = await render(sheet());
  expect(
    container.queryAll((node) => node.type === 'GlassSurface')[0].props
  ).toMatchObject({ level: 3, blur: false });
});

it('fills the sheet opaquely where chrome gets no blur view (Android)', async () => {
  const os = Platform.OS;
  Platform.OS = 'android';
  try {
    const { container } = await render(sheet());
    expect(
      container.queryAll((node) => node.type === 'GlassSurface')[0].props.fill
    ).toBe(require('@/constants/themes').darkTheme.colors.background);
  } finally {
    Platform.OS = os;
  }
});

it('keeps the translucent level three fill over the iOS blur view', async () => {
  const os = Platform.OS;
  Platform.OS = 'ios';
  try {
    const { container } = await render(sheet());
    expect(
      container.queryAll((node) => node.type === 'GlassSurface')[0].props.fill
    ).toBeUndefined();
  } finally {
    Platform.OS = os;
  }
});

it('uses native glass in the app color scheme when available', async () => {
  mockNative = true;
  const { container } = await render(sheet());
  expect(
    container.queryAll((node) => node.type === 'NativeGlassView')[0].props
      .colorScheme
  ).toBe('dark');
  expect(
    container.queryAll((node) => node.type === 'GlassSurface')
  ).toHaveLength(0);
});

it('unmounts after a controlled dismissal without requesting another close', async () => {
  const { rerender } = await render(sheet());
  await rerender(sheet(false));
  expect(screen.queryByText('Filter')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await rerender(sheet());
  expect(screen.getByText('Filter')).toBeTruthy();
});

it('draws an overlay last in its Modal, over the scrim and the sheet', async () => {
  const { container } = await render(
    <GlassSheet
      visible
      title="Filter"
      onClose={onClose}
      overlay={<Text testID="overlay">Prompt</Text>}
    >
      <Text>Options</Text>
    </GlassSheet>
  );
  const [modal] = container.queryAll((node) => node.type === 'Modal');
  const overlay = screen.getByTestId('overlay');
  expect(modal.children).toHaveLength(2);
  expect(modal.children[1]).toBe(overlay);
});

it('hands screen readers to the overlay while there is one', async () => {
  const sheet = (overlay?: React.ReactNode) => (
    <GlassSheet visible title="Filter" onClose={onClose} overlay={overlay}>
      <Text>Options</Text>
    </GlassSheet>
  );
  const { container, rerender } = await render(sheet());
  const layers = () => {
    const [modal] = container.queryAll((node) => node.type === 'Modal');
    const [content] = container.queryAll(
      (node) => node.props.accessibilityLabel === 'Filter'
    );
    const outer = modal.children[0] as typeof modal;
    return {
      hidden: outer.props.accessibilityElementsHidden,
      android: outer.props.importantForAccessibility,
      modal: content.props.accessibilityViewIsModal,
    };
  };
  const alone = { hidden: false, android: 'auto', modal: true };
  expect(layers()).toEqual(alone);
  await rerender(sheet(<Text>Prompt</Text>));
  expect(layers()).toEqual({
    hidden: true,
    android: 'no-hide-descendants',
    modal: false,
  });
  await rerender(sheet());
  expect(layers()).toEqual(alone);
});
