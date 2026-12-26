import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { TransferToAirgapFlow } from '@/components/remoteSigner/TransferToAirgapFlow';
import type { OwnKeyAccount } from '@/services/wallet/ownKeyCustody';
import type { RemoteSignerRequest } from '@/types/remoteSigner';
import { mintReviewAck } from '@/services/remoteSigner/reviewAck';
import ExportAccountsScreen from '../ExportAccountsScreen';
import ImportFromOnlineWalletScreen from '../ImportFromOnlineWalletScreen';
import SignatureDisplayScreen from '../SignatureDisplayScreen';

const mockAccount = {
  id: 'id',
  label: 'Account',
  type: 'standard',
  address: 'A'.repeat(58),
} as OwnKeyAccount;
let mockAnimated = true;
const mockRouteParams: { request: RemoteSignerRequest; reviewAck?: string } = {
  request: { id: 'request', txns: [] } as unknown as RemoteSignerRequest,
};
// The expo-crypto preset mock returns no value.
jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual('crypto').randomUUID(),
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({}),
  useRoute: () => ({ params: mockRouteParams }),
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);
jest.mock('@/hooks/useSecureScreen', () => ({ useSecureScreen: () => {} }));
jest.mock('@/hooks/useCoverPaused', () => ({ useCoverPaused: () => false }));
jest.mock('@/hooks/useOwnKeyAccounts', () => ({
  useOwnKeyAccounts: () => [mockAccount],
}));
jest.mock('@/services/wallet/ownKeyCustody', () => ({
  filterOwnKeyAccounts: async () => [],
}));
jest.mock('@/store/walletStore', () => ({ useWalletStore: () => [] }));
jest.mock('@/store/networkStore', () => ({ useCurrentNetwork: () => 'test' }));
jest.mock('@/store/remoteSignerStore', () => ({
  useSignerConfig: () => ({ deviceId: 'device' }),
  useRemoteSignerStore: () => jest.fn(),
}));
jest.mock('@/services/remoteSigner', () => ({
  shouldUseAnimatedQR: () => mockAnimated,
  RemoteSignerService: {
    createSignedPairingPayload: async () => ({}),
    createSuccessResponse: () => ({}),
    encodePayload: () => 'payload',
  },
}));
jest.mock('@/services/network/config', () => ({
  getNetworkConfig: () => ({ genesisHash: '' }),
  findNetworkConfig: () => ({ kind: 'mainnet' }),
}));
jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    hasPin: async () => true,
    inspectSecretSlot: async () => ({ state: 'key-matches' }),
    getPrivateKey: async () => new Uint8Array(),
  },
}));
jest.mock('@/components/UnifiedAuthModal', () => () => null);
jest.mock('@/services/secure/freshAuth', () => ({
  withFreshAuth: async () => new Uint8Array(),
  registerFreshAuthPrompter: () => () => {},
}));
jest.mock('@/services/secure/keyManager', () => ({}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    readWalletStrict: async () => ({ accounts: [mockAccount] }),
  },
}));
jest.mock('@/services/transactions', () => ({ TransactionService: {} }));
jest.mock('@/utils/keyIdentity', () => ({ keyBelongsToAddress: () => true }));
jest.mock('@/utils/signatureVerification', () => ({}));
jest.mock('@/utils/arc0300', () => ({
  generateArc0300AccountExportUri: () => 'payload',
  parseArc0300AccountImportUri: () => ({
    kind: 'standard',
    entries: [{ privateKeyBase64: 'fixture' }],
  }),
  normalizeBase64ToHex: () => '',
}));
jest.mock('@/utils/address', () => ({
  formatAddress: (address: string) => address,
}));
jest.mock('algosdk', () => ({
  encodeAddress: () => mockAccount.address,
  makePaymentTxnWithSuggestedParamsFromObject: () => ({
    signTxn: () => new Uint8Array(),
  }),
}));
jest.mock('@/components/remoteSigner/SignerAuthModal', () => {
  const { Text } = require('react-native');
  return function AuthPrompt({
    visible,
    onSuccess,
  }: {
    visible: boolean;
    onSuccess: () => void;
  }) {
    return visible ? <Text onPress={onSuccess}>Unlock</Text> : null;
  };
});
jest.mock('@/components/remoteSigner/AnimatedQRScanner', () => {
  const { Text } = require('react-native');
  return {
    AnimatedQRScanner: ({ onScan }: { onScan: () => void }) => (
      <Text onPress={onScan}>Scan</Text>
    ),
  };
});
jest.mock('@/components/remoteSigner/AnimatedQRCode', () => {
  const { View } = require('react-native');
  return { AnimatedQRCode: () => <View testID="qr" /> };
});
jest.mock('@/components/remoteSigner', () =>
  require('@/components/remoteSigner/AnimatedQRCode')
);
jest.mock('react-native-qrcode-svg', () => {
  const { View } = require('react-native');
  return function StaticCode(props: object) {
    return <View {...props} testID="qr" />;
  };
});

async function expectWhiteFrame() {
  const qr = await screen.findByTestId('qr');
  const frame = StyleSheet.flatten(qr.parent!.props.style);
  expect(frame?.backgroundColor).toBe('white');
  expect(frame.padding).toBeGreaterThanOrEqual(16);
  return qr;
}

it.each([true, false])(
  'frames the pairing code in white with animation set to %s',
  async (animated) => {
    mockAnimated = animated;
    await render(<ExportAccountsScreen />);
    await fireEvent.press(screen.getByText('Generate Pairing QR'));
    await fireEvent.press(screen.getByText('Unlock'));
    const qr = await expectWhiteFrame();
    if (!animated)
      expect(qr.props).toMatchObject({
        color: '#000000',
        backgroundColor: 'white',
      });
  }
);
it('frames the import confirmation in white', async () => {
  await render(<ImportFromOnlineWalletScreen />);
  await fireEvent.press(screen.getByText('Start Scanning'));
  await fireEvent.press(screen.getByText('Scan'));
  await expectWhiteFrame();
});
it('frames the transfer code in white', async () => {
  await render(
    <TransferToAirgapFlow
      account={mockAccount}
      onCancel={jest.fn()}
      onSuccess={jest.fn()}
    />
  );
  await fireEvent.press(screen.getByText('I Understand, Continue'));
  await expectWhiteFrame();
});
it('frames the signature response in white', async () => {
  mockRouteParams.reviewAck = mintReviewAck(mockRouteParams.request);
  await render(<SignatureDisplayScreen />);
  await expectWhiteFrame();
});
