/**
 * The rekey's airgap check accepts only the answer to its own request. The
 * request, the signatures and the checks are real; the node is mocked.
 *
 * SECURITY NOTE: the key is a throwaway account generated at runtime.
 */
import React from 'react';
import algosdk from 'algosdk';
import { Buffer } from 'buffer';
import { act, fireEvent, render } from '@testing-library/react-native';

let mockScan: (data: string) => unknown = () => {};
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-crypto', () => ({
  ...jest.requireActual('expo-crypto'),
  randomUUID: () => jest.requireActual('crypto').randomUUID(),
}));
jest.mock('@/services/secure/keyManager', () => ({ SecureKeyManager: {} }));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    on: () => () => {},
    off: () => {},
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {},
  LedgerAlgorandService: {},
}));
jest.mock('@/components/remoteSigner/AnimatedQRCode', () => {
  const { Text } = require('react-native');
  return {
    AnimatedQRCode: ({ data }: { data: string }) => (
      <Text testID="qr">{data}</Text>
    ),
  };
});
jest.mock('@/components/remoteSigner/AnimatedQRScanner', () => ({
  AnimatedQRScanner: ({ onScan }: { onScan: (data: string) => unknown }) => {
    mockScan = onScan;
    return null;
  },
}));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  initialWindowMetrics: null,
}));

import { AirgapVerificationFlow } from '../AirgapVerificationFlow';
import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import { RemoteSignerService } from '@/services/remoteSigner';
import { NetworkId } from '@/types/network';
import type { RemoteSignerRequest } from '@/types/remoteSigner';

const NET = NetworkId.VOI_MAINNET;
const config = getNetworkConfig(NET);
const suggestedParams: algosdk.SuggestedParams = {
  fee: 1000,
  minFee: 1000,
  flatFee: true,
  firstValid: 1000,
  lastValid: 2000,
  genesisID: config.genesisId,
  genesisHash: new Uint8Array(Buffer.from(config.genesisHash, 'base64')),
};
const signer = algosdk.generateAccount();
const address = signer.addr.toString();
const onSuccess = jest.fn();
const onFailure = jest.fn();

beforeEach(() => {
  Object.assign(NetworkService.getInstance(NET), {
    algodClient: {
      getTransactionParams: () => ({ do: async () => suggestedParams }),
    },
  });
});

/** Shows the request, and scans what `sign` answers to it. */
async function scanAnswer(
  sign: (requested: algosdk.Transaction) => Uint8Array
) {
  const view = await render(
    <AirgapVerificationFlow
      targetAccount={{ address, label: 'Signer' } as never}
      networkId={NET}
      onVerificationSuccess={onSuccess}
      onVerificationFailure={onFailure}
      onCancel={jest.fn()}
    />
  );
  await view.findByText('Scan Signed Response');
  const request = RemoteSignerService.decodePayload(
    view.getByTestId('qr').props.children
  ) as RemoteSignerRequest;
  const requested = algosdk.decodeUnsignedTransaction(
    Buffer.from(request.txns[0].b, 'base64')
  );
  await fireEvent.press(view.getByText('Scan Signed Response'));
  const data = RemoteSignerService.encodePayload(
    RemoteSignerService.createSuccessResponse(request.id, [sign(requested)])
  );
  await act(async () => void (await mockScan(data)));
  return view;
}

it('accepts the requested transaction, and reports it on Continue', async () => {
  const view = await scanAnswer((requested) => requested.signTxn(signer.sk));
  expect(view.getByText('The airgap device has been verified.')).toBeTruthy();
  expect(onSuccess).not.toHaveBeenCalled();
  await fireEvent.press(view.getByText('Continue'));
  expect(onSuccess).toHaveBeenCalledTimes(1);
});

it('refuses another self-payment, validly signed by the same address', async () => {
  const view = await scanAnswer(() =>
    algosdk
      .makePaymentTxnWithSuggestedParamsFromObject({
        sender: address,
        receiver: address,
        amount: 0,
        suggestedParams: { ...suggestedParams, firstValid: 1, lastValid: 1000 },
      })
      .signTxn(signer.sk)
  );
  expect(view.getByText('Verification Failed')).toBeTruthy();
  expect(view.queryByText('Continue')).toBeNull();
  await fireEvent.press(view.getByText('Cancel'));
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(onSuccess).not.toHaveBeenCalled();
});

it('keeps its own two choices after a refusal', async () => {
  const view = await scanAnswer(() => new Uint8Array([1, 2, 3]));
  expect(view.getByText('Try Again')).toBeTruthy();
  expect(view.getByText('Cancel')).toBeTruthy();
  expect(view.queryByText('Start Over')).toBeNull();
});
