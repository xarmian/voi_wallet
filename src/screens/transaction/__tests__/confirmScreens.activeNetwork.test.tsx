/**
 * Key registration, application call and application info work on the active
 * network. A route network that isn't active shows the switch prompt in place
 * of the screen; the way out goes back.
 */

import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { holdApproval } from '@/__tests__/fixtures/holdApproval';
import KeyregConfirmScreen from '../KeyregConfirmScreen';
import AppCallConfirmScreen from '../AppCallConfirmScreen';
import AppInfoModal from '../../app/AppInfoModal';

const VOI = 'voi-mainnet';
const ALGO = 'algorand-mainnet';
const ADDRESS = 'OWNADDRESS';
const PROMPT = 'This request is for Algorand; you are on Voi Network.';

let mockParams: Record<string, unknown>;
let mockActive = VOI;
const mockGoBack = jest.fn();
const mockEnsureActiveNetwork = jest.fn(async (_id: string) => {});
const mockInstanceNetworks: string[] = [];
let mockModalRequest: { networkId?: string } | null = null;

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: mockGoBack, canGoBack: () => true }),
  useRoute: () => ({ params: mockParams }),
}));
const mockWalletState = {
  wallet: { accounts: [{ id: 'acct', address: 'OWNADDRESS' }] },
};
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector(mockWalletState),
  useActiveAccount: () => ({ id: 'acct', address: 'OWNADDRESS' }),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => mockActive,
}));
jest.mock('@/services/network/ensureActiveNetwork', () => ({
  ensureActiveNetwork: (id: string) => mockEnsureActiveNetwork(id),
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => {
      mockInstanceNetworks.push(networkId);
      return {
        getIndexerClient: () => ({
          lookupApplications: () => ({
            do: async () => ({ application: undefined }),
          }),
        }),
      };
    },
  },
}));
jest.mock('@/hooks/useRequestFee', () => ({
  useRequestFee: () => ({ fee: 1000, error: undefined, reload: () => {} }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({ cleanup: jest.fn() }),
}));
jest.mock('@/components/UnifiedTransactionAuthModal', () => ({
  __esModule: true,
  default: ({ request }: { request: { networkId?: string } | null }) => {
    mockModalRequest = request;
    return null;
  },
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/hooks/useThemedStyles', () => ({
  useThemedStyles: (create: (theme: unknown) => unknown) =>
    create(require('@/constants/themes').lightTheme),
  useThemeColors: () => require('@/constants/themes').lightTheme.colors,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/components/common/GlassCard', () => ({
  GlassCard: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = require('react-native');
  return { SafeAreaView: View };
});

beforeEach(() => {
  mockActive = VOI;
  mockGoBack.mockReset();
  mockEnsureActiveNetwork.mockReset();
  mockEnsureActiveNetwork.mockResolvedValue(undefined);
  mockInstanceNetworks.length = 0;
  mockModalRequest = null;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('KeyregConfirm', () => {
  it('builds on the active network when the route names none', async () => {
    mockActive = ALGO;
    mockParams = { address: ADDRESS, isOnline: false };
    const view = await render(<KeyregConfirmScreen />);
    await holdApproval(view.getAllByText('Go Offline').at(-1)!);
    expect(mockModalRequest?.networkId).toBe(ALGO);
  });

  it('a route network that is not active offers Switch or Reject, not the request', async () => {
    mockParams = { address: ADDRESS, isOnline: false, networkId: ALGO };
    const view = await render(<KeyregConfirmScreen />);
    expect(view.getByText(PROMPT)).toBeTruthy();
    expect(view.getByText('Switch')).toBeTruthy();
    expect(view.queryByText('Go Offline')).toBeNull();
    await act(async () => {
      fireEvent.press(view.getByText('Switch'));
    });
    expect(mockEnsureActiveNetwork).toHaveBeenCalledWith(ALGO);
    await fireEvent.press(view.getByText('Reject'));
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });
});

describe('AppCallConfirm', () => {
  it('builds on the active network when the route names none', async () => {
    mockActive = ALGO;
    mockParams = { senderAddress: ADDRESS, appId: 123 };
    const view = await render(<AppCallConfirmScreen />);
    await holdApproval(view.getByText('Execute'));
    expect(mockModalRequest?.networkId).toBe(ALGO);
  });

  it('a route network that is not active offers Switch or Reject, not the request', async () => {
    mockParams = { senderAddress: ADDRESS, appId: 123, networkId: ALGO };
    const view = await render(<AppCallConfirmScreen />);
    expect(view.getByText(PROMPT)).toBeTruthy();
    expect(view.queryByText('Execute')).toBeNull();
    await fireEvent.press(view.getByText('Reject'));
    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockEnsureActiveNetwork).not.toHaveBeenCalled();
  });
});

describe('AppInfoModal', () => {
  it('reads the application on the active network when the route names none', async () => {
    mockActive = ALGO;
    mockParams = { appId: 123 };
    await render(<AppInfoModal />);
    await act(async () => {});
    expect(mockInstanceNetworks.length).toBeGreaterThan(0);
    expect(mockInstanceNetworks.every((id) => id === ALGO)).toBe(true);
  });

  it('a route network that is not active shows the prompt and reads nothing', async () => {
    mockParams = { appId: 123, networkId: ALGO };
    const view = await render(<AppInfoModal />);
    await act(async () => {});
    expect(view.getByText(PROMPT)).toBeTruthy();
    expect(mockInstanceNetworks).toEqual([]);
    await fireEvent.press(view.getByText('Cancel'));
    expect(mockGoBack).toHaveBeenCalledTimes(1);
  });
});
