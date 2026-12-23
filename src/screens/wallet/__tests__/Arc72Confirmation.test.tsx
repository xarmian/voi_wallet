/**
 * An ARC-72 send on the confirmation screen, with the real builders and the
 * real send service on a faked algod client: the group that is priced on the
 * screen is the one that is signed.
 */
import React from 'react';
import { Alert, View as MockView } from 'react-native';
import { act, render } from '@testing-library/react-native';
import algosdk from 'algosdk';
import { makeAccount, makeAddress } from '@/__tests__/fixtures/algorand';
import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import { TransactionService } from '@/services/transactions';
import { ARC200_RECONFIRM_MESSAGE } from '@/services/transactions/arc200MbrRace';
import { NetworkId } from '@/types/network';
import { activateApproval } from './helpers/activateApproval';
import TransactionConfirmationScreen from '../TransactionConfirmationScreen';

const mockSender = makeAccount('arc72-confirm:sender');
const APP_ID = 7;
const ESCROW = algosdk.getApplicationAddress(APP_ID).toString();
const mockAccount = { id: 'a', address: mockSender.addr, type: 'standard' };

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
jest.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ authState: { biometricEnabled: false } }),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
    getSigningInfo: async (address: string) => ({
      canSign: true,
      signingAddress: address,
      isRekeyed: false,
      scheme: 'ed25519',
    }),
    getLedgerSigningInfo: async () => null,
    signTransaction: async (txn: { signTxn: (sk: Uint8Array) => Uint8Array }) =>
      txn.signTxn(mockSender.sk),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: async () => [mockAccount] },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: {},
}));
jest.mock('@/services/nft', () => ({
  NFTService: { getDisplayName: () => 'Ocean' },
}));
jest.mock('@/services/names', () => ({ getNameProvider: () => null }));

let mockParams: Record<string, unknown>;
const mockReplace = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: mockParams }),
  useNavigation: () => ({ replace: mockReplace, goBack: jest.fn() }),
}));
jest.mock('@/store/walletStore', () => ({
  useActiveAccount: () => mockAccount,
  useWalletStore: Object.assign(
    (select: (state: unknown) => unknown) =>
      select({ wallet: { accounts: [] } }),
    { getState: () => ({}) }
  ),
}));
jest.mock('@/store/networkStore', () => ({
  useCurrentNetwork: () => 'voi-mainnet',
}));
jest.mock('@/store/experimentalStore', () => ({
  useIsMessagingEnabled: () => false,
}));
jest.mock('@/screens/social/useMessagingSession', () => ({
  useMessagingSession: () => null,
}));
jest.mock('@/store/groupsStore', () => ({ useGroupThread: () => null }));
jest.mock('@/services/auth/transactionAuthController', () => ({
  useTransactionAuthController: () => ({ cleanup: jest.fn() }),
}));
let mockAuth: any;
jest.mock('@/components/UnifiedTransactionAuthModal', () => (props: any) => {
  mockAuth = props;
  return null;
});
jest.mock('@/components/envoi/EnvoiProfileCard', () => () => null);
jest.mock('@/components/common/NFTBackground', () => ({
  NFTBackground: MockView,
}));
jest.mock('@/components/common/UniversalHeader', () => () => null);

const network = NetworkService.getInstance(NetworkId.VOI_MAINNET);
const realAlgod = network.getAlgodClient();
/** Answers a simulation of this many transactions. */
const simulate = jest.fn();
const submit = jest.fn();
let alert: jest.SpyInstance;

const accepted = async (count: number) => ({
  txnGroups: [
    { txnResults: Array.from({ length: count }, () => ({ txnResult: {} })) },
  ],
});

beforeEach(() => {
  simulate.mockReset().mockImplementation(accepted);
  submit.mockReset();
  mockReplace.mockClear();
  const { genesisHash, genesisId } = getNetworkConfig(NetworkId.VOI_MAINNET);
  (network as any).algodClient = {
    getTransactionParams: () => ({
      do: async () => ({
        flatFee: false,
        fee: 0n,
        minFee: 1000n,
        firstValid: 100n,
        lastValid: 1100n,
        genesisID: genesisId,
        genesisHash: new Uint8Array(Buffer.from(genesisHash, 'base64')),
      }),
    }),
    simulateTransactions: (request: algosdk.modelsv2.SimulateRequest) => ({
      do: () => simulate(request.txnGroups[0].txns.length),
    }),
    sendRawTransaction: () => ({ do: submit }),
  };
  mockParams = {
    networkId: NetworkId.VOI_MAINNET,
    recipient: makeAddress(2),
    amount: '1',
    assetDecimals: 0,
    assetType: 'arc72',
    contractId: APP_ID,
    tokenId: '9',
    assetSymbol: 'Ocean',
    // Not what the built group costs, so it shows if it is ever used.
    estimatedFee: 999_999,
    fromAccount: mockAccount,
    nftToken: { metadata: { name: 'Ocean' } },
  };
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  (network as any).algodClient = realAlgod;
});

type View = Awaited<ReturnType<typeof render>>;
const confirmButton = (view: View) =>
  view.getByRole('button', { name: 'Confirm & Send' });
const group = () => mockAuth.request.transferParams.preparedGroup;
const typesOf = (transactions: algosdk.Transaction[]) =>
  transactions.map((txn) => txn.type);

it('holds Confirm and shows no fee until the group is built', async () => {
  let answer!: () => void;
  simulate.mockImplementation(
    (count: number) =>
      new Promise((resolve) => (answer = () => resolve(accepted(count))))
  );
  const view = await render(<TransactionConfirmationScreen />);
  await act(async () => {});
  expect(confirmButton(view)).toBeDisabled();
  expect(view.getByText('—')).toBeVisible();
  expect(view.queryByText(/\d VOI$/)).toBeNull();
  await activateApproval(confirmButton(view));
  expect(mockAuth.visible).toBe(false);

  await act(async () => answer());
  expect(view.getByText('0.001000 VOI')).toBeVisible();
  expect(view.queryByText('—')).toBeNull();
  expect(confirmButton(view)).not.toBeDisabled();
});

it.each([
  ['without', ['appl'], '0.001000 VOI'],
  ['with', ['pay', 'appl'], '0.030500 VOI'],
])(
  'prices and signs one group, %s the storage payment',
  async (_label, types, fee) => {
    if (types.length === 2)
      simulate.mockImplementation(async (count: number) =>
        count === 2
          ? accepted(2)
          : { txnGroups: [{ failureMessage: 'below min' }] }
      );
    const view = await render(<TransactionConfirmationScreen />);
    expect(await view.findByText(fee)).toBeVisible();
    await activateApproval(confirmButton(view));

    expect(mockAuth.request.type).toBe('arc72_transfer');
    expect(typesOf(group().transactions)).toEqual(types);
    const simulations = simulate.mock.calls.length;
    const signed = await TransactionService.buildTransaction(
      mockAuth.request.transferParams
    );
    expect((signed as any).transactions).toBe(group().transactions);
    expect(simulate).toHaveBeenCalledTimes(simulations);
  }
);

it('rebuilds once with the payment when the contract lost its spare balance', async () => {
  submit.mockRejectedValue(
    Object.assign(
      new Error(
        `TransactionPool.Remember: transaction ABC: account ${ESCROW} balance 645100 below min 673600 (0 assets)`
      ),
      { response: { status: 400 } }
    )
  );
  /** Sends what was confirmed, and hands the failure to the screen. */
  const sendAndFail = async () => {
    const { transferParams } = mockAuth.request;
    const error = await TransactionService.sendTransaction(
      transferParams,
      mockAccount as never
    ).then(
      () => undefined,
      (failure: unknown) => failure
    );
    expect(error).toBeInstanceOf(Error);
    const { formatErrorMessage, onComplete } = mockAuth;
    const shown = formatErrorMessage(error);
    await act(async () => onComplete(false, { error }));
    return shown;
  };

  const view = await render(<TransactionConfirmationScreen />);
  await view.findByText('0.001000 VOI');
  await activateApproval(confirmButton(view));
  const first = group();
  expect(typesOf(first.transactions)).toEqual(['appl']);

  await expect(sendAndFail()).resolves.toBe(ARC200_RECONFIRM_MESSAGE);
  expect(alert).toHaveBeenCalledWith('Confirm Again', ARC200_RECONFIRM_MESSAGE);
  expect(mockReplace).not.toHaveBeenCalled();
  // Nothing is sent again until the new cost is confirmed.
  expect(submit).toHaveBeenCalledTimes(1);
  expect(await view.findByText('0.030500 VOI')).toBeVisible();

  await activateApproval(confirmButton(view));
  const second = group();
  expect(second).not.toBe(first);
  expect(typesOf(second.transactions)).toEqual(['pay', 'appl']);
  expect(second.transactions[0].payment.receiver.toString()).toBe(ESCROW);

  // A second refusal is a failed send: there is no third group.
  const simulations = simulate.mock.calls.length;
  await sendAndFail();
  expect(simulate).toHaveBeenCalledTimes(simulations);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith(
    'TransactionResult',
    expect.objectContaining({ isSuccess: false, fee: 30_500 })
  );
});

it('builds no group for an ASA NFT', async () => {
  mockParams = {
    ...mockParams,
    assetType: 'asa',
    assetId: 2001,
    contractId: undefined,
    tokenId: undefined,
    estimatedFee: 1000,
    nftToken: { metadata: { name: 'Ocean' }, asa: { assetId: 2001 } },
  };
  const view = await render(<TransactionConfirmationScreen />);
  await act(async () => {});
  expect(view.getByText('0.001000 VOI')).toBeVisible();
  await activateApproval(confirmButton(view));
  expect(mockAuth.request).toMatchObject({
    type: 'asa_transfer',
    transferParams: { assetId: 2001, preparedGroup: undefined },
  });
  expect(simulate).not.toHaveBeenCalled();
});
