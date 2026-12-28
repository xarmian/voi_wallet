/**
 * An ARC-200 send is paid for in the native coin: the fees, plus the storage
 * payment when the contract needs one. The balances and the cost come from the
 * real network and token services on a faked algod client, with the token list
 * and the price stubbed. Signing, the wallet's accounts and the send history
 * are mocked: they are not what is tested here.
 */
import algosdk from 'algosdk';
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';

const mockWalletAccounts: { address: string; type: string }[] = [];

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  __esModule: true,
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/services/ledger/transport', () => ({
  __esModule: true,
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({
  __esModule: true,
  ledgerAlgorandService: {},
}));
jest.mock('@/services/secure/keyManager', () => ({
  __esModule: true,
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
  },
}));
jest.mock('@/services/security/transactionTracker', () => ({
  __esModule: true,
  TransactionTracker: { validateNewTransaction: async () => [] },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    getAllAccounts: async () => mockWalletAccounts,
    getCurrentWallet: async () => ({ accounts: mockWalletAccounts }),
  },
}));

import { NetworkService } from '@/services/network';
import { getNetworkConfig } from '@/services/network/config';
import { TransactionService } from '@/services/transactions';

const SENDER = makeAddress('arc200-min:sender');
const RECIPIENT = makeAddress('arc200-min:recipient');
const APP_ID = 12345;
const HELD = 5_000n;
const WITH_STORAGE = 2_000n + 28_500n;

const TOO_FEW = 'Insufficient ARC-200 token balance';
const COST_SHORT = 'Insufficient VOI balance for ARC-200 transfer fees and MBR';
const MIN_BALANCE_ERROR =
  'Transaction would violate minimum balance requirement';

const network = NetworkService.getInstance(NetworkId.VOI_MAINNET);
const realAlgod = network.getAlgodClient();
let funds: bigint;
let minBalance: bigint;
/** Whether the contract can pay for the new holder's storage itself. */
let spare: boolean;

beforeEach(() => {
  funds = 5_000_000n;
  minBalance = 100_000n;
  spare = true;
  mockWalletAccounts.length = 0;
  mockWalletAccounts.push({ address: SENDER, type: AccountType.STANDARD });
  const { genesisId, genesisHash } = getNetworkConfig(NetworkId.VOI_MAINNET);
  const readAccount = async () => ({ amount: funds, minBalance, assets: [] });
  (network as any).algodClient = {
    accountInformation: () => ({
      do: readAccount,
      exclude: () => ({ do: readAccount }),
    }),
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
      do: async () => {
        const { txns } = request.txnGroups[0];
        return {
          txnGroups: [
            {
              failureMessage:
                spare || txns.length === 2 ? undefined : 'below min',
              txnResults: txns.map(() => ({ txnResult: {} })),
            },
          ],
        };
      },
    }),
  };
  jest.spyOn(network as any, 'getPricingData').mockResolvedValue({});
  jest.spyOn(network as any, 'getMimirAssets').mockResolvedValue([
    {
      assetType: 'arc200',
      contractId: APP_ID,
      balance: HELD.toString(),
      decimals: 0,
      name: 'Token',
      symbol: 'TKN',
    },
  ]);
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => {
  (network as any).algodClient = realAlgod;
});

const validate = (amount = HELD) =>
  TransactionService.validateTransaction(
    {
      from: SENDER,
      to: RECIPIENT,
      amount,
      assetType: 'arc200',
      contractId: APP_ID,
      networkId: NetworkId.VOI_MAINNET,
    },
    { address: SENDER, type: AccountType.STANDARD }
  );

describe("the sender's minimum balance", () => {
  it.each([
    ['without the storage payment', true, 100_000n, 1_000n],
    ['with the storage payment', false, 100_000n, WITH_STORAGE],
    ['when the account holds more', false, 380_000n, WITH_STORAGE],
  ])('is kept back %s', async (_label, canPay, minimum, cost) => {
    spare = canPay;
    minBalance = minimum;
    funds = cost + minimum;
    await expect(validate()).resolves.toEqual([]);
    funds -= 1n;
    await expect(validate()).resolves.toEqual([MIN_BALANCE_ERROR]);
    funds = cost;
    await expect(validate()).resolves.toEqual([MIN_BALANCE_ERROR]);
    funds = cost - 1n;
    await expect(validate()).resolves.toEqual([COST_SHORT, MIN_BALANCE_ERROR]);
  });

  it('is apart from the token balance, which is reported first', async () => {
    funds = 1_000n + minBalance;
    await expect(validate()).resolves.toEqual([]);
    await expect(validate(HELD + 1n)).resolves.toEqual([TOO_FEW]);
    funds -= 1n;
    await expect(validate(HELD + 1n)).resolves.toEqual([
      TOO_FEW,
      MIN_BALANCE_ERROR,
    ]);
  });
});

describe('the smallest amount', () => {
  it('is one base unit, not the least a native send may be', async () => {
    await expect(validate(1n)).resolves.toEqual([]);
    await expect(validate(999n)).resolves.toEqual([]);
    await expect(validate(0n)).resolves.toContain(
      'Amount must be greater than 0'
    );
  });
});

describe('a token balance that could not be read', () => {
  it('refuses the send without saying that the token is not held', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest
      .mocked((network as any).getMimirAssets)
      .mockRejectedValue(new Error('503'));
    await expect(validate()).resolves.toEqual([
      "Couldn't check your balance of this token. Try again.",
    ]);
    jest.mocked((network as any).getMimirAssets).mockResolvedValue([]);
    await expect(validate()).resolves.toEqual([
      'ARC-200 token not found in account',
    ]);
  });
});
