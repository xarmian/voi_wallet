/**
 * The add and edit form for a custom network: field errors show, tokens are
 * entered hidden, the node check blocks the form while it runs and its fixed
 * message shows on failure. In edit the genesis is read-only, and the active
 * network can't be edited at all.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';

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
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return {
    SafeAreaView: View,
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));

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
