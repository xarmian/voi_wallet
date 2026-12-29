import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render } from '@testing-library/react-native';
import { AccountType } from '@/types/wallet';
import { resetCoverForTests, setCovered } from '@/utils/lockCover';

let mockModalVisible: boolean | undefined;
jest.mock('react-native', () => {
  const native = jest.requireActual('react-native');
  const descriptors = Object.getOwnPropertyDescriptors(native);
  descriptors.Modal = {
    configurable: true,
    enumerable: true,
    value: (props: React.ComponentProps<typeof native.Modal>) => {
      mockModalVisible = props.visible;
      const { ShownModal } = require('@/__tests__/fixtures/ShownModal');
      return <ShownModal {...props} native={native.Modal} />;
    },
  };
  return Object.defineProperties({}, descriptors);
});

let mockAppMode = 'wallet';
let mockSignerConfig: { deviceName: string } | null = null;

const mockInitializeSignerConfig = jest.fn<Promise<void>, [string]>();
const mockSetAppMode = jest.fn<Promise<void>, [string]>();
const mockRemoteSignerState = {
  initialize: jest.fn(),
  setAppMode: mockSetAppMode,
  initializeSignerConfig: mockInitializeSignerConfig,
  updateSignerDeviceName: jest.fn(),
};
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: (
    selector: (state: typeof mockRemoteSignerState) => unknown
  ) => selector(mockRemoteSignerState),
  useRemoteSignerInitialized: () => true,
  useAppMode: () => mockAppMode,
  useSignerConfig: () => mockSignerConfig,
  usePairedSignersArray: () => [],
}));
const mockAccounts: never[] = [];
let mockWalletAccounts: { id: string }[] = mockAccounts;
let mockHookAccounts: unknown;
const mockWalletState = {
  refresh: jest.fn(),
  wallet: { accounts: [] as { type: AccountType }[] },
};
jest.mock('@/store/walletStore', () => ({
  useAccounts: () => mockWalletAccounts,
  useWalletStore: (selector: (state: typeof mockWalletState) => unknown) =>
    selector(mockWalletState),
}));
jest.mock('@/hooks/useOwnKeyAccounts', () => ({
  useOwnKeyAccounts: (accounts: unknown) => {
    mockHookAccounts = accounts;
    return mockAccounts;
  },
}));
jest.mock('@/services/wallet/ownKeyCustody', () => ({
  filterTransferableAccounts: jest.fn(),
}));
jest.mock('expo-updates', () => ({ reloadAsync: jest.fn() }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: jest.fn(), navigate: jest.fn() }),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/remoteSigner/TransferToAirgapFlow', () => ({
  TransferToAirgapFlow: () => null,
}));

import RemoteSignerSettingsScreen from '../RemoteSignerSettingsScreen';

beforeEach(() => {
  resetCoverForTests();
  mockModalVisible = undefined;
  mockAppMode = 'wallet';
  mockSignerConfig = null;
  mockWalletAccounts = mockAccounts;
  mockHookAccounts = undefined;
  mockWalletState.wallet.accounts = [];
  mockInitializeSignerConfig.mockResolvedValue(undefined);
  mockSetAppMode.mockResolvedValue(undefined);
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(async () => {
  await cleanup();
  resetCoverForTests();
  jest.restoreAllMocks();
});

async function openSetup() {
  const view = await render(<RemoteSignerSettingsScreen />);
  expect(mockModalVisible).toBe(false);
  await fireEvent.press(view.getByText('Signer Mode'));
  expect(view.getByText('Set Up Signer Mode')).toBeTruthy();
  await fireEvent.changeText(
    view.getByPlaceholderText('e.g., My Secure Phone'),
    'Test signer'
  );
  return view;
}

it('DEFECT: hides the setup Modal while covered and restores it uncovered', async () => {
  const view = await openSetup();
  expect(mockModalVisible).toBe(true);
  await act(async () => setCovered(true));
  expect(mockModalVisible).toBe(false);
  await act(async () => setCovered(false));
  expect(mockModalVisible).toBe(true);
  expect(view.getByPlaceholderText('e.g., My Secure Phone').props.value).toBe(
    'Test signer'
  );
});

it('DEFECT: Set Up is absent covered and initializes exactly once uncovered', async () => {
  const view = await openSetup();
  await act(async () => setCovered(true));
  expect(view.queryByText('Set Up')).toBeNull();
  expect(mockInitializeSignerConfig).not.toHaveBeenCalled();
  expect(mockSetAppMode).not.toHaveBeenCalled();
  await act(async () => setCovered(false));
  await fireEvent.press(view.getByText('Set Up'));
  expect(mockInitializeSignerConfig).toHaveBeenCalledTimes(1);
  expect(mockInitializeSignerConfig).toHaveBeenCalledWith('Test signer');
  expect(mockSetAppMode).toHaveBeenCalledTimes(1);
  expect(mockSetAppMode).toHaveBeenCalledWith('signer');
  expect(mockModalVisible).toBe(false);
});

it('REGRESSION: pending setup survives cover transitions and finishes exactly once', async () => {
  let finishSetup!: () => void;
  const pendingSetup = new Promise<void>((resolve) => {
    finishSetup = resolve;
  });
  mockInitializeSignerConfig.mockReturnValueOnce(pendingSetup);
  const view = await openSetup();
  // fireEvent awaits the async handler, so drive the cover concurrently while
  // still awaiting the press through completion.
  await Promise.all([
    (async () => {
      await fireEvent.press(view.getByText('Set Up'));
    })(),
    (async () => {
      // Let fireEvent finish its act scope before starting another one.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mockInitializeSignerConfig).toHaveBeenCalledTimes(1);
      expect(mockSetAppMode).not.toHaveBeenCalled();
      await act(async () => setCovered(true));
      await act(async () => setCovered(false));
      expect(mockModalVisible).toBe(true);
      expect(mockSetAppMode).not.toHaveBeenCalled();
      await act(async () => setCovered(true));
      await act(async () => {
        finishSetup();
        await pendingSetup;
      });
    })(),
  ]);
  expect(mockSetAppMode).toHaveBeenCalledTimes(1);
  expect(mockSetAppMode).toHaveBeenCalledWith('signer');
  await act(async () => setCovered(false));
  expect(mockModalVisible).toBe(false);
  expect(view.queryByText('Set Up Signer Mode')).toBeNull();
  expect(mockInitializeSignerConfig).toHaveBeenCalledTimes(1);
  expect(mockSetAppMode).toHaveBeenCalledTimes(1);
});

it('checks which accounts can be transferred in wallet mode only', async () => {
  mockWalletAccounts = [{ id: 'held' }];
  mockAppMode = 'signer';
  await render(<RemoteSignerSettingsScreen />);
  expect(mockHookAccounts).toEqual([]);
  await cleanup();
  mockAppMode = 'wallet';
  await render(<RemoteSignerSettingsScreen />);
  expect(mockHookAccounts).toBe(mockWalletAccounts);
});

describe('post-quantum mode-switch notice', () => {
  const notice =
    'This wallet holds a post-quantum account. Signer Mode offers no post-quantum features (upgrade, key repair, self-test). Switch back to Wallet Mode to use them; your keys stay on this device.';
  const signerRestart =
    'Switching to Signer Mode will restart the app. Network services will be disabled for enhanced security.';

  it('includes the notice after the restart message when a Falcon record is held', async () => {
    mockSignerConfig = { deviceName: 'Test signer' };
    mockWalletState.wallet.accounts = [{ type: AccountType.FALCON }];
    const view = await render(<RemoteSignerSettingsScreen />);
    await fireEvent.press(view.getByText('Signer Mode'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Restart Required',
      `${signerRestart}\n\n${notice}`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Restart', onPress: expect.any(Function) },
      ]
    );
    expect(mockModalVisible).toBe(false);
  });

  it('preserves the exact restart message without a Falcon record', async () => {
    mockSignerConfig = { deviceName: 'Test signer' };
    mockWalletState.wallet.accounts = [{ type: AccountType.STANDARD }];
    const view = await render(<RemoteSignerSettingsScreen />);
    await fireEvent.press(view.getByText('Signer Mode'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Restart Required',
      signerRestart,
      expect.any(Array)
    );
  });

  it.each(['Continue', 'Cancel'])(
    'shows the notice before first-time setup and handles %s',
    async (choice) => {
      mockWalletState.wallet.accounts = [{ type: AccountType.FALCON }];
      const view = await render(<RemoteSignerSettingsScreen />);
      await fireEvent.press(view.getByText('Signer Mode'));
      expect(Alert.alert).toHaveBeenCalledTimes(1);
      expect(Alert.alert).toHaveBeenCalledWith('Post-Quantum Account', notice, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Continue', onPress: expect.any(Function) },
      ]);
      expect(mockModalVisible).toBe(false);
      const buttons = jest.mocked(Alert.alert).mock.calls[0][2]!;
      await act(() =>
        buttons.find((button) => button.text === choice)!.onPress?.()
      );
      expect(mockModalVisible).toBe(choice === 'Continue');
      if (choice === 'Continue') {
        expect(view.getByText('Set Up Signer Mode')).toBeTruthy();
        expect(
          view.getByPlaceholderText('e.g., My Secure Phone').props.value
        ).toBe('');
      } else {
        expect(view.queryByText('Set Up Signer Mode')).toBeNull();
      }
      expect(mockSetAppMode).not.toHaveBeenCalled();
    }
  );

  it('opens first-time setup directly without a Falcon record', async () => {
    mockWalletState.wallet.accounts = [{ type: AccountType.STANDARD }];
    const view = await render(<RemoteSignerSettingsScreen />);
    await fireEvent.press(view.getByText('Signer Mode'));
    expect(mockModalVisible).toBe(true);
    expect(view.getByText('Set Up Signer Mode')).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('preserves the wallet-mode restart message even with a Falcon record', async () => {
    mockAppMode = 'signer';
    mockSignerConfig = { deviceName: 'Test signer' };
    mockWalletState.wallet.accounts = [{ type: AccountType.FALCON }];
    const view = await render(<RemoteSignerSettingsScreen />);
    await fireEvent.press(view.getByText('Wallet Mode'));
    expect(Alert.alert).toHaveBeenCalledWith(
      'Restart Required',
      'Switching to Wallet Mode will restart the app. Network services will be enabled for full functionality.',
      expect.any(Array)
    );
    expect(mockModalVisible).toBe(false);
  });
});
