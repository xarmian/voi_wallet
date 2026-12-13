/**
 * Importing accounts from a signer also saves the pairing. When the saved
 * pairings cannot be read, the import stops before it adds any account: adding
 * them first would leave accounts with no pairing, and a retry would fail
 * because they already exist.
 */
import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

const mockAddAccount = jest.fn(async (_request: unknown) => {});
const mockAddPairedSigner = jest.fn(async (_info: unknown) => {});
const mockEnsureLoaded = jest.fn(async () => {});
jest.mock('@/store/walletStore', () => ({
  useWalletStore: (selector: (state: unknown) => unknown) =>
    selector({ addRemoteSignerAccount: mockAddAccount }),
}));
jest.mock('@/store/remoteSignerStore', () => ({
  useRemoteSignerStore: (selector: (state: unknown) => unknown) =>
    selector({
      addPairedSigner: mockAddPairedSigner,
      ensurePairedSignersLoaded: mockEnsureLoaded,
    }),
}));

jest.mock('@/services/remoteSigner', () => ({
  RemoteSignerService: {
    verifyPairing: () => ({
      status: 'v2-verified',
      pairing: {
        dev: 'signer-1',
        name: 'Signer',
        accounts: [{ addr: 'ADDRESS-1' }, { addr: 'ADDRESS-2' }],
      },
    }),
  },
  AnimatedQRService: {},
  isUrEncodedFrame: () => false,
  mapVerifiedPairingToImportRequests: (pairing: {
    accounts: { addr: string }[];
  }) => pairing.accounts.map(({ addr }) => ({ address: addr })),
}));
jest.mock('@/components/remoteSigner', () => {
  const { Button } = require('react-native');
  return {
    AnimatedQRScanner: ({ onScan }: { onScan: (data: string) => void }) => (
      <Button title="Fake scan" onPress={() => onScan('{}')} />
    ),
  };
});

const mockGoBack = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ goBack: mockGoBack }),
}));
jest.mock('@/utils/jsqrLoader', () => ({ jsQR: null }));
jest.mock('@/utils/clipboard', () => ({ getFromClipboard: jest.fn() }));
jest.mock('@/hooks/useThemedStyles', () => ({ useThemedStyles: () => ({}) }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: require('react-native').View,
}));
jest.mock('@/components/common/Ionicons', () => ({ Ionicons: () => null }));

import ImportRemoteSignerScreen from '../ImportRemoteSignerScreen';

const UNREADABLE =
  "Your paired signers couldn't be read, so nothing was changed. Try again.";

let alert: jest.SpyInstance;
beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockEnsureLoaded.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  alert.mockRestore();
  (console.error as jest.Mock).mockRestore();
});

async function scanAndImport() {
  const screen = await render(<ImportRemoteSignerScreen />);
  await fireEvent.press(screen.getByText('Fake scan'));
  await fireEvent.press(await screen.findByText('Import 2 Accounts'));
  await waitFor(() => expect(alert).toHaveBeenCalled());
  return screen;
}

it('adds no account and shows the message when the pairings cannot be read', async () => {
  mockEnsureLoaded.mockRejectedValue(new Error(UNREADABLE));
  const screen = await scanAndImport();
  expect(alert.mock.calls[0].slice(0, 2)).toEqual(['Error', UNREADABLE]);
  expect(mockAddAccount).not.toHaveBeenCalled();
  expect(mockAddPairedSigner).not.toHaveBeenCalled();
  // Back on the preview, so the import can be tried again.
  expect(await screen.findByText('Import 2 Accounts')).toBeTruthy();
});

it('loads the pairings before it adds the accounts', async () => {
  await scanAndImport();
  expect(alert.mock.calls[0][0]).toBe('Success');
  expect(mockAddAccount).toHaveBeenCalledTimes(2);
  expect(mockAddPairedSigner).toHaveBeenCalledWith(
    expect.objectContaining({
      deviceId: 'signer-1',
      addresses: ['ADDRESS-1', 'ADDRESS-2'],
    })
  );
  expect(mockEnsureLoaded.mock.invocationCallOrder[0]).toBeLessThan(
    mockAddAccount.mock.invocationCallOrder[0]
  );
});
