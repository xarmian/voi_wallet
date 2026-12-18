jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

/**
 * A screen opened for a network that isn't active shows one prompt in place
 * of its content: switch (through ensureActiveNetwork) or go back. The
 * content renders only once the switch has finished. A network the person
 * can't use offers the way back only.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { render, fireEvent, act } from '@testing-library/react-native';
import { StackActions } from '@react-navigation/native';
import { useNetworkStore } from '@/store/networkStore';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';

const mockEnsureActiveNetwork = jest.fn();
jest.mock('@/services/network/ensureActiveNetwork', () => ({
  ...jest.requireActual('@/services/network/ensureActiveNetwork'),
  ensureActiveNetwork: (id: string) => mockEnsureActiveNetwork(id),
}));
let mockAvailable: (id: string) => boolean = () => true;
jest.mock('@/services/network/config', () => ({
  ...jest.requireActual('@/services/network/config'),
  isNetworkAvailable: (id: string) => mockAvailable(id),
}));
jest.mock('@/components/common/UniversalHeader', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }), {
  virtual: true,
});
const mockNavigation = {
  canGoBack: jest.fn(() => true),
  goBack: jest.fn(),
  navigate: jest.fn(),
  dispatch: jest.fn(),
};
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => mockNavigation,
}));

let mockFontScale = 1;
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({
    width: 750,
    height: 1334,
    scale: 2,
    fontScale: mockFontScale,
  }),
}));
afterEach(() => {
  mockFontScale = 1;
});

import { RouteNetworkGate } from '../NetworkSwitchPrompt';

const PROMPT = 'This request is for Algorand; you are on Voi Network.';

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const onCancel = jest.fn();
const screen = (networkId?: string) => (
  <RouteNetworkGate
    networkId={networkId}
    title="Send"
    cancelLabel="Cancel"
    onCancel={onCancel}
  >
    <Text>the form</Text>
  </RouteNetworkGate>
);

beforeEach(() => {
  useNetworkStore.setState({ currentNetwork: VOI });
  mockAvailable = () => true;
  onCancel.mockReset();
  mockNavigation.canGoBack.mockReset().mockReturnValue(true);
  mockNavigation.goBack.mockReset();
  mockNavigation.navigate.mockReset();
  mockNavigation.dispatch.mockReset();
  mockEnsureActiveNetwork.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

it('renders the content when the route names no network', async () => {
  const view = await render(screen());
  expect(view.getByText('the form')).toBeTruthy();
  expect(view.queryByText(PROMPT)).toBeNull();
});

it('renders the content when the route names the active network', async () => {
  const view = await render(screen(VOI));
  expect(view.getByText('the form')).toBeTruthy();
  expect(view.queryByText('Switch')).toBeNull();
});

it('shows the prompt instead of the content for another network', async () => {
  const view = await render(screen(ALGO));
  expect(view.getByText(PROMPT)).toBeTruthy();
  expect(view.getByText('Switch')).toBeTruthy();
  expect(view.getByText('Cancel')).toBeTruthy();
  expect(view.queryByText('the form')).toBeNull();
});

it('Switch renders the content only once ensureActiveNetwork has finished', async () => {
  const switching = deferred();
  mockEnsureActiveNetwork.mockImplementation(async (id: string) => {
    await switching.promise;
    useNetworkStore.setState({ currentNetwork: id });
  });
  const view = await render(screen(ALGO));
  await act(async () => {
    fireEvent.press(view.getByText('Switch'));
  });
  expect(mockEnsureActiveNetwork).toHaveBeenCalledWith(ALGO);
  expect(view.queryByText('the form')).toBeNull();
  await act(async () => {
    switching.resolve();
  });
  expect(view.getByText('the form')).toBeTruthy();
  expect(view.queryByText(PROMPT)).toBeNull();
  expect(onCancel).not.toHaveBeenCalled();
});

it('a failed switch keeps the prompt with its error and the way back', async () => {
  mockEnsureActiveNetwork.mockRejectedValue(new Error('pref save failed'));
  const view = await render(screen(ALGO));
  await act(async () => {
    fireEvent.press(view.getByText('Switch'));
  });
  expect(view.getByText(PROMPT)).toBeTruthy();
  expect(
    view.getByText("Couldn't switch to Algorand. Try again, or go back.")
  ).toBeTruthy();
  expect(view.queryByText('the form')).toBeNull();
  await fireEvent.press(view.getByText('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('draws the way out in the body text colour, not the muted one that reads as disabled', async () => {
  const { lightTheme } = require('@/constants/themes');
  const view = await render(screen(ALGO));
  expect(StyleSheet.flatten(view.getByText('Cancel').props.style).color).toBe(
    lightTheme.colors.text
  );
});

it('lets a long network name wrap beside its icon', async () => {
  const view = await render(screen(ALGO));
  expect(
    StyleSheet.flatten(view.getByText('Algorand').props.style).flexShrink
  ).toBe(1);
});

describe('the choice to stay on the active network', () => {
  const onStay = jest.fn();
  const choice = (
    <RouteNetworkGate
      networkId={ALGO}
      title="Send"
      cancelLabel="Cancel"
      onCancel={onCancel}
      stayLabel="Use on this network"
      onStay={onStay}
    >
      <Text>the form</Text>
    </RouteNetworkGate>
  );

  it('offers independent actions to switch, stay, or cancel', async () => {
    const view = await render(choice);
    expect(
      view.getByText(
        "This request is for Algorand. You're on Voi Network. Switch to Algorand, or use it on Voi Network as it is."
      )
    ).toBeTruthy();
    const stay = view.getByText('Use on this network');
    const buttons = [
      view.getByText('Switch'),
      stay,
      view.getByText('Cancel'),
    ].map((label) => label.parent!);
    expect(buttons[0].parent!.children).toEqual(buttons);
    expect(
      StyleSheet.flatten(buttons[0].parent!.props.style).flexDirection
    ).toBe('column');
    for (const button of buttons) {
      expect(StyleSheet.flatten(button.props.style)).toMatchObject({
        width: '100%',
        minHeight: 48,
      });
    }
    await fireEvent.press(stay);
    expect(onStay).toHaveBeenCalledTimes(1);
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    await fireEvent.press(view.getByText('Switch'));
    expect(mockEnsureActiveNetwork).toHaveBeenCalledWith(ALGO);
    await fireEvent.press(view.getByText('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('still offers stay and cancel when switching is unavailable', async () => {
    mockAvailable = () => false;
    const view = await render(choice);
    expect(
      view.getByText(
        'This request is for Algorand. Enable test networks to use it there, or use it on Voi Network as it is.'
      )
    ).toBeTruthy();
    expect(view.queryByText('Switch')).toBeNull();
    expect(view.getByText('Use on this network')).toBeTruthy();
    expect(view.getByText('Cancel')).toBeTruthy();
  });

  it('disables staying while switching', async () => {
    const switching = deferred();
    mockEnsureActiveNetwork.mockReturnValue(switching.promise);
    const view = await render(choice);
    await fireEvent.press(view.getByText('Switch'));
    const stay = view.getByText('Use on this network');
    expect(stay).toBeDisabled();
    await fireEvent.press(stay);
    expect(onStay).not.toHaveBeenCalled();
    await act(async () => switching.resolve());
    expect(stay).toBeEnabled();
  });

  it('keeps the original prompt when staying is not offered', async () => {
    const view = await render(screen(ALGO));
    expect(view.getByText(PROMPT)).toBeTruthy();
    expect(view.queryByText(/^Use on /)).toBeNull();
  });
});

describe('the button bar', () => {
  const renderBar = async (fontScale: number) => {
    mockFontScale = fontScale;
    const view = await render(screen(ALGO));
    const labels = [view.getByText('Cancel'), view.getByText('Switch')];
    const buttons = labels.map((label) => label.parent!);
    const row = buttons[0].parent!;
    expect(row.children).toEqual(buttons);
    return {
      labels,
      row: StyleSheet.flatten(row.props.style),
      buttons: buttons.map((button) => StyleSheet.flatten(button.props.style)),
    };
  };

  it('is one line of equal columns at the default text size', async () => {
    const { row, buttons } = await renderBar(1);

    expect(row).not.toHaveProperty('flexWrap');
    for (const button of buttons) {
      expect(button).toMatchObject({ flexGrow: 1, width: 0, minHeight: 48 });
      expect(button).not.toHaveProperty('flex');
      expect(button).not.toHaveProperty('height');
      expect(button).not.toHaveProperty('paddingVertical');
      expect(button).not.toHaveProperty('paddingHorizontal');
    }
  });

  it('wraps, and each button grows to fit its label, at large text', async () => {
    const { labels, row, buttons } = await renderBar(3.571);

    expect(row).toMatchObject({ flexWrap: 'wrap', rowGap: 8 });
    for (const button of buttons) {
      expect(button).toMatchObject({
        flexGrow: 1,
        flexBasis: 'auto',
        minHeight: 48,
        paddingVertical: 8,
        paddingHorizontal: 8,
      });
      expect(button).not.toHaveProperty('flex');
      expect(button).not.toHaveProperty('height');
      expect(button).not.toHaveProperty('width');
    }
    for (const label of labels) {
      expect(StyleSheet.flatten(label.props.style).textAlign).toBe('center');
    }
  });
});

it('Cancel goes back without switching', async () => {
  const view = await render(screen(ALGO));
  await fireEvent.press(view.getByText('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
});

it('a network the person cannot use offers the way back only', async () => {
  mockAvailable = (id) => id !== ALGO;
  const view = await render(screen(ALGO));
  expect(view.getByText('Enable test networks to use Algorand.')).toBeTruthy();
  expect(view.queryByText('Switch')).toBeNull();
  expect(view.queryByText(PROMPT)).toBeNull();
  expect(view.queryByText('the form')).toBeNull();
  await fireEvent.press(view.getByText('Cancel'));
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('a switch away while the content is shown brings the prompt back', async () => {
  useNetworkStore.setState({ currentNetwork: ALGO });
  const view = await render(screen(ALGO));
  expect(view.getByText('the form')).toBeTruthy();
  await act(async () => {
    useNetworkStore.setState({ currentNetwork: VOI });
  });
  expect(view.getByText(PROMPT)).toBeTruthy();
  expect(view.queryByText('the form')).toBeNull();
});

describe('the default way out, when the screen passes no onCancel', () => {
  const unhandled = (
    <RouteNetworkGate
      networkId={ALGO}
      title="Key Registration"
      cancelLabel="Reject"
    >
      <Text>the form</Text>
    </RouteNetworkGate>
  );

  it('goes back when there is a screen to go back to', async () => {
    const view = await render(unhandled);
    await act(async () => {
      fireEvent.press(view.getByText('Reject'));
    });
    expect(mockNavigation.goBack).toHaveBeenCalledTimes(1);
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
  });

  it('replaces the screen with Home when a link opened it as the only route', async () => {
    mockNavigation.canGoBack.mockReturnValue(false);
    const view = await render(unhandled);
    await act(async () => {
      fireEvent.press(view.getByText('Reject'));
    });
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    // Replaced, not navigated: navigate would push Home and keep the request
    // under it (leaveRoute.test.ts shows the resulting stacks).
    expect(mockNavigation.navigate).not.toHaveBeenCalled();
    expect(mockNavigation.dispatch).toHaveBeenCalledWith(
      StackActions.replace('Main', { screen: 'Home' })
    );
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
  });
});
