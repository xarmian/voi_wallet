/**
 * This version never rekeys a post-quantum account, so Settings' "Rekey
 * Account" row stays visible but shows why instead of opening the rekey
 * screen. A standard account opens it as before.
 */

import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import SettingsScreen from '../SettingsScreen';
import { AccountMetadata, AccountType } from '@/types/wallet';
import { POST_QUANTUM_REKEY_COPY } from '@/services/secure/falcon/postQuantum';

let mockActive: AccountMetadata;
let mockThemeMode: 'light' | 'dark' = 'light';
const mockNavigate = jest.fn();
const mockNavigation = { navigate: mockNavigate, goBack: jest.fn() };
jest.mock('@/hooks/useFoundAccountsSummary', () => ({
  useFoundAccountsSummary: () => ({
    summary: null,
    error: false,
    reload: jest.fn(),
  }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => mockNavigation,
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockActive,
  useAccounts: () => [mockActive],
  useWalletSettings: () => ({}),
  useWalletStore: Object.assign(
    (selector: (state: object) => unknown) => selector({}),
    { getState: () => ({ wallet: { accounts: [mockActive] } }) }
  ),
}));
jest.mock('@/store/networkStore', () => ({
  useIsCurrentNetworkHealthy: () => true,
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { probeSecretPresenceStrict: jest.fn() },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => {
    const themes = require('@/constants/themes');
    return {
      theme: mockThemeMode === 'dark' ? themes.darkTheme : themes.lightTheme,
    };
  },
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
jest.mock('@/components/account/AccountListModal', () => () => null);
jest.mock('@/components/account/AddAccountModal', () => () => null);
jest.mock('@/components/account/RenameAccountModal', () => () => null);
jest.mock('@/components/network/NetworkIndicator', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));

const account = (type: AccountType) =>
  ({ id: 'acct-1', address: 'ADDR', type, label: 'Alice' }) as AccountMetadata;

beforeEach(() => {
  mockNavigate.mockReset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe.each(['light', 'dark'] as const)('%s theme', (mode) => {
  beforeEach(() => {
    mockThemeMode = mode;
  });

  it('a post-quantum account: the row shows the rekey copy and never opens the rekey screen', async () => {
    mockActive = account(AccountType.FALCON);
    const view = await render(<SettingsScreen />);
    expect(view.getByText('Rekey Account')).toBeTruthy();
    expect(view.getByText(POST_QUANTUM_REKEY_COPY)).toBeTruthy();
    await fireEvent.press(view.getByText('Rekey Account'));
    expect(mockNavigate).not.toHaveBeenCalledWith(
      'RekeyAccount',
      expect.anything()
    );
    // The row itself is disabled: its press never reaches the handler, whose
    // own post-quantum check would otherwise show this alert.
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('a standard account: the row opens the rekey screen as before', async () => {
    mockActive = account(AccountType.STANDARD);
    const view = await render(<SettingsScreen />);
    expect(view.queryByText(POST_QUANTUM_REKEY_COPY)).toBeNull();
    await fireEvent.press(view.getByText('Rekey Account'));
    expect(mockNavigate).toHaveBeenCalledWith('RekeyAccount', {
      accountId: 'acct-1',
    });
  });
});
