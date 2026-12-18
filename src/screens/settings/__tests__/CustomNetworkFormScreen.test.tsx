/**
 * The add and edit form for a custom network: field errors show, tokens are
 * entered hidden, the node check blocks the form while it runs and its fixed
 * message shows on failure. In edit the genesis is read-only, and the active
 * network can't be edited at all.
 */
import React from 'react';
import {
  Alert,
  DeviceEventEmitter,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
} from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';

jest.mock('react-native-reanimated', () =>
  require('react-native-reanimated/mock')
);

let mockParams: { networkId?: string } | undefined;
const mockNavigation = {
  goBack: jest.fn(),
  isFocused: () => true,
  setOptions: jest.fn(),
  addListener: jest.fn(() => () => {}),
};
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
  useRoute: () => ({ params: mockParams }),
}));
let mockCurrentNetwork = 'voi-mainnet';
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockCurrentNetwork,
}));
const mockAdd = jest.fn();
const mockEdit = jest.fn();
const mockDelete = jest.fn();
jest.mock('@/services/network/customNetworkActions', () => ({
  addCustomNetwork: (...a: unknown[]) => mockAdd(...a),
  editCustomNetwork: (...a: unknown[]) => mockEdit(...a),
  deleteCustomNetwork: (...a: unknown[]) => mockDelete(...a),
}));
const mockSwitchByPerson = jest.fn();
jest.mock('@/services/network/switchByPerson', () => ({
  switchNetworkByPerson: (id: string) => mockSwitchByPerson(id),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
let mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => mockInsets,
  };
});
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

import { TabBarInsets } from '@/components/navigation/TabBarInsets';
import CustomNetworkFormScreen from '../CustomNetworkFormScreen';
import { customEntry } from '@/__tests__/fixtures/customNetwork';
import { installCustomNetworks } from '@/services/network/customNetworks';
import { NodeCheckError } from '@/services/network/nodeIdentity';

const entry = customEntry();
const PRIVACY =
  "This node will see this wallet's addresses and balances on this network.";

beforeEach(() => {
  mockParams = undefined;
  mockCurrentNetwork = 'voi-mainnet';
  mockInsets = { top: 0, bottom: 0, left: 0, right: 0 };
  mockNavigation.goBack.mockReset();
  mockNavigation.setOptions.mockReset();
  mockAdd.mockReset().mockResolvedValue(entry.id);
  mockEdit.mockReset().mockResolvedValue(undefined);
  mockDelete.mockReset().mockResolvedValue(undefined);
  mockSwitchByPerson.mockReset().mockResolvedValue(undefined);
  installCustomNetworks([], {});
});
afterEach(() => {
  installCustomNetworks([], {});
  jest.restoreAllMocks();
});

const fill = async (view: Awaited<ReturnType<typeof render>>) => {
  await fireEvent.changeText(view.getByLabelText('Name'), 'Fixture');
  await fireEvent.changeText(view.getByLabelText('Token symbol'), 'fix');
  await fireEvent.changeText(view.getByLabelText('Algod URL'), entry.algodUrl);
  await fireEvent.changeText(
    view.getByLabelText('Indexer URL'),
    entry.indexerUrl
  );
  await fireEvent.changeText(
    view.getByLabelText('Genesis ID'),
    entry.genesisId
  );
  await fireEvent.changeText(
    view.getByLabelText('Genesis hash'),
    entry.genesisHash
  );
};

describe('add', () => {
  it('carries the one privacy line', async () => {
    const view = await render(<CustomNetworkFormScreen />);
    expect(view.getAllByText(PRIVACY)).toHaveLength(1);
  });

  it('shows field errors on submit and checks nothing', async () => {
    const view = await render(<CustomNetworkFormScreen />);
    await fireEvent.changeText(
      view.getByLabelText('Algod URL'),
      'http://algod.example'
    );
    await fireEvent.press(view.getByText('Check and save'));
    expect(view.getByText('Enter a name.')).toBeTruthy();
    expect(view.getByText('Use an https:// address.')).toBeTruthy();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('takes tokens hidden', async () => {
    const view = await render(<CustomNetworkFormScreen />);
    for (const label of ['Algod token', 'Indexer token']) {
      const field = view.getByLabelText(label);
      expect(field.props.secureTextEntry).toBe(true);
      expect(field.props.autoCorrect).toBe(false);
      expect(field.props.autoCapitalize).toBe('none');
    }
  });

  it('upper-cases the token symbol', async () => {
    const view = await render(<CustomNetworkFormScreen />);
    await fireEvent.changeText(view.getByLabelText('Token symbol'), 'fix');
    expect(view.getByLabelText('Token symbol').props.value).toBe('FIX');
  });

  it('blocks the form while the node check runs, then goes back', async () => {
    let finish!: (id: string) => void;
    mockAdd.mockReturnValue(
      new Promise<string>((resolve) => {
        finish = resolve;
      })
    );
    const view = await render(<CustomNetworkFormScreen />);
    await fill(view);
    await fireEvent.press(view.getByText('Check and save'));
    expect(view.getByText('Checking node…')).toBeTruthy();
    expect(view.getByLabelText('Name').props.editable).toBe(false);
    expect(view.getByLabelText('Algod URL').props.editable).toBe(false);
    expect(mockNavigation.setOptions).toHaveBeenLastCalledWith({
      gestureEnabled: false,
    });
    expect(mockAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Fixture',
        nativeToken: 'FIX',
        genesisHash: entry.genesisHash,
      })
    );
    await act(async () => finish(entry.id));
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });

  it('shows the fixed check message on a mismatch and stays', async () => {
    const failure = new NodeCheckError('mismatch', 'indexer', {
      genesisId: 'other-v1',
      genesisHash: 'OTHER',
    });
    mockAdd.mockRejectedValue(failure);
    const view = await render(<CustomNetworkFormScreen />);
    await fill(view);
    await fireEvent.press(view.getByText('Check and save'));
    expect(await view.findByText(failure.message)).toBeTruthy();
    expect(failure.message).toBe(
      'The indexer node is on a different network (genesis ID other-v1, hash OTHER).'
    );
    expect(mockNavigation.goBack).not.toHaveBeenCalled();
    expect(view.getByLabelText('Name').props.editable).not.toBe(false);
  });
});

describe('edit', () => {
  beforeEach(() => {
    installCustomNetworks(
      [{ ...entry, algodTokenSet: true, indexerTokenSet: false }],
      { [entry.id]: { algod: 'saved-token', indexer: '' } }
    );
    mockParams = { networkId: entry.id };
  });

  it('shows the genesis read-only and never the saved token', async () => {
    const view = await render(<CustomNetworkFormScreen />);
    expect(view.getByLabelText('Genesis ID').props.editable).toBe(false);
    expect(view.getByLabelText('Genesis hash').props.editable).toBe(false);
    expect(
      view.getByText('To change these, delete the network and add it again.')
    ).toBeTruthy();
    const algodToken = view.getByLabelText('Algod token');
    expect(algodToken.props.value).toBe('');
    expect(algodToken.props.placeholder).toBe('Saved. Leave blank to keep.');
    expect(view.queryByText('saved-token')).toBeNull();
    expect(view.getByText('Check and save')).toBeTruthy();
  });

  it('for the active network, shows the switch notice and no save', async () => {
    mockCurrentNetwork = entry.id;
    const view = await render(<CustomNetworkFormScreen />);
    expect(
      view.getByText('Switch to another network to edit Fixture (Unverified).')
    ).toBeTruthy();
    expect(view.queryByText('Check and save')).toBeNull();
    expect(view.getByLabelText('Name').props.editable).toBe(false);
    await fireEvent.press(view.getByText('Switch to Voi Network'));
    expect(mockSwitchByPerson).toHaveBeenCalledWith('voi-mainnet');
  });

  it('confirms a delete, naming the switch when the network is active', async () => {
    mockCurrentNetwork = entry.id;
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const view = await render(<CustomNetworkFormScreen />);
    await fireEvent.press(view.getByText('Delete network'));
    expect(alert).toHaveBeenCalledWith(
      'Delete Fixture (Unverified)?',
      'Its saved node tokens are deleted too. The wallet switches to Voi Network first.',
      expect.any(Array)
    );
    const confirm = alert.mock.calls[0][2]!.find((b) => b.text === 'Delete')!;
    await act(async () => {
      await confirm.onPress!();
    });
    expect(mockDelete).toHaveBeenCalledWith(entry.id);
    expect(mockNavigation.goBack).toHaveBeenCalled();
  });
});

type Node = {
  type: unknown;
  props: Record<string, unknown>;
  parent: Node | null;
};

// The form's ScrollView: the host scroll view holding the privacy line.
const scrollViewOf = (view: Awaited<ReturnType<typeof render>>) => {
  for (
    let n = (view.getByText(PRIVACY) as unknown as Node).parent;
    n;
    n = n.parent
  ) {
    if (n.type === 'RCTScrollView')
      return n as unknown as Parameters<typeof within>[0];
  }
  throw new Error('no ScrollView around the form');
};

const footerPaddingBottom = (view: Awaited<ReturnType<typeof render>>) =>
  StyleSheet.flatten(view.getByTestId('custom-network-footer').props.style)
    .paddingBottom;

describe('primary action stays on screen', () => {
  it('DEFECT Check and save sits in a footer outside the scroll view', async () => {
    const view = await render(<CustomNetworkFormScreen />);
    expect(
      within(view.getByTestId('custom-network-footer')).getByText(
        'Check and save'
      )
    ).toBeTruthy();
    expect(within(scrollViewOf(view)).queryByText('Check and save')).toBeNull();
  });

  it('DEFECT a save error shows in the footer, above the button', async () => {
    const failure = new NodeCheckError('mismatch', 'indexer', {
      genesisId: 'other-v1',
      genesisHash: 'OTHER',
    });
    mockAdd.mockRejectedValue(failure);
    const view = await render(<CustomNetworkFormScreen />);
    await fill(view);
    await fireEvent.press(view.getByText('Check and save'));
    expect(await view.findByText(failure.message)).toBeTruthy();
    const footer = within(view.getByTestId('custom-network-footer'));
    const error = footer.getByText(failure.message) as unknown as Node;
    expect(within(scrollViewOf(view)).queryByText(failure.message)).toBeNull();
    expect(view.getAllByText(failure.message)).toHaveLength(1);
    // The error comes before the button in the footer.
    const children = (
      view.getByTestId('custom-network-footer') as unknown as {
        children: unknown[];
      }
    ).children;
    const button = footer.getByText('Check and save') as unknown as Node;
    const indexIn = (node: Node) => {
      for (let n: Node | null = node; n; n = n.parent) {
        const i = children.indexOf(n);
        if (i >= 0) return i;
      }
      return -1;
    };
    expect(indexIn(error)).toBeGreaterThanOrEqual(0);
    expect(indexIn(error)).toBeLessThan(indexIn(button));
  });

  it('in a tab, the footer adds no home-indicator inset', async () => {
    mockInsets = { top: 0, bottom: 34, left: 0, right: 0 };
    const view = await render(
      <TabBarInsets bottom={mockInsets.bottom}>
        <CustomNetworkFormScreen />
      </TabBarInsets>
    );
    expect(footerPaddingBottom(view)).toBe(12);
  });

  it('keeps the home-indicator inset out of the footer while typing', async () => {
    mockInsets.bottom = 34;
    const view = await render(
      <TabBarInsets bottom={34}>
        <CustomNetworkFormScreen />
      </TabBarInsets>
    );
    await act(async () => {
      DeviceEventEmitter.emit(
        Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
        {}
      );
    });
    expect(footerPaddingBottom(view)).toBe(12);
  });

  it.each(['android', 'ios'] as const)(
    'reserves only the visible tab bar below the footer on %s',
    async (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
      mockInsets = { top: 40, bottom: 34, left: 0, right: 0 };
      const view = await render(
        <TabBarInsets bottom={34}>
          <CustomNetworkFormScreen />
        </TabBarInsets>
      );
      const checkFooter = (height: number) => {
        expect(view.getByTestId('tab-keyboard-spacer')).toHaveStyle({ height });
        const footer = view.getByTestId('custom-network-footer');
        expect(StyleSheet.flatten(footer.props.style).marginBottom ?? 0).toBe(
          0
        );
        expect(footerPaddingBottom(view)).toBe(12);
      };
      const ios = os === 'ios';
      checkFooter(110);
      // The window stays 800 points tall, even after the keyboard opens.
      const form = view.root!;
      await fireEvent(form, 'layout', {
        persist: jest.fn(),
        nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } },
      });
      await act(async () => {
        DeviceEventEmitter.emit(ios ? 'keyboardWillShow' : 'keyboardDidShow', {
          endCoordinates: { height: ios ? 320 : 286, screenY: 480 },
        });
      });
      checkFooter(0);
      expect(form).toHaveStyle(
        ios ? { paddingBottom: 320 } : { height: 480, flex: 0 }
      );
      expect(
        within(scrollViewOf(view)).getByLabelText('Genesis hash')
      ).toBeTruthy();
      await act(async () => {
        DeviceEventEmitter.emit(
          ios ? 'keyboardWillHide' : 'keyboardDidHide',
          {}
        );
      });
      checkFooter(110);
      expect(form).toHaveStyle({ flex: 1 });
      expect(StyleSheet.flatten(form.props.style).paddingBottom ?? 0).toBe(0);
    }
  );

  it.each(['android', 'ios'] as const)(
    'outside tabs on %s the form keeps the home-indicator inset without keyboard avoidance',
    async (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      const avoidingView = jest.spyOn(KeyboardAvoidingView.prototype, 'render');
      mockInsets.bottom = 34;
      const view = await render(<CustomNetworkFormScreen />);
      expect(avoidingView).not.toHaveBeenCalled();
      expect(footerPaddingBottom(view)).toBe(46);
      expect(view.getByTestId('tab-keyboard-spacer')).toHaveStyle({
        height: 0,
      });
    }
  );

  it('REGRESSION the active network shows no footer button', async () => {
    installCustomNetworks(
      [{ ...entry, algodTokenSet: true, indexerTokenSet: false }],
      { [entry.id]: { algod: 'saved-token', indexer: '' } }
    );
    mockParams = { networkId: entry.id };
    mockCurrentNetwork = entry.id;
    const view = await render(<CustomNetworkFormScreen />);
    expect(view.queryByText('Check and save')).toBeNull();
    expect(view.queryByTestId('custom-network-footer')).toBeNull();
  });

  it('REGRESSION edit mode keeps Delete network in the scroll view', async () => {
    installCustomNetworks(
      [{ ...entry, algodTokenSet: true, indexerTokenSet: false }],
      { [entry.id]: { algod: 'saved-token', indexer: '' } }
    );
    mockParams = { networkId: entry.id };
    const view = await render(<CustomNetworkFormScreen />);
    expect(within(scrollViewOf(view)).getByText('Delete network')).toBeTruthy();
  });
});
