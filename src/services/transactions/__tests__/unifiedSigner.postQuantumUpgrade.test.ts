/**
 * The post-quantum upgrade behind the existing auth modal: a 'rekey' request
 * that asks for the upgrade goes to the upgrade service, which derives the
 * target itself. A request that also names a target is refused before
 * anything is signed; a plain rekey still needs its target.
 */
import { makeAddress } from '@/__tests__/fixtures/algorand';
import { AccountType } from '@/types/wallet';
import { NetworkId } from '@/types/network';

jest.mock('@/services/network', () => ({
  __esModule: true,
  networkService: {},
  NetworkService: { getInstance: () => ({}) },
}));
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
  SecureKeyManager: {},
}));
const mockSendRekey = jest.fn();
jest.mock('@/services/transactions', () => ({
  TransactionService: {
    sendRekeyTransaction: (...args: unknown[]) => mockSendRekey(...args),
  },
}));
const mockUpgrade = jest.fn();
jest.mock('@/services/wallet/postQuantumUpgrade', () => ({
  upgradeToPostQuantum: (...args: unknown[]) => mockUpgrade(...args),
}));

import { UnifiedTransactionSigner } from '../unifiedSigner';

const SOURCE = makeAddress('pq-unified:source');
const TARGET = makeAddress('pq-unified:target');
const account = {
  id: 'src',
  address: SOURCE,
  type: AccountType.STANDARD,
} as never;

beforeEach(() => {
  mockUpgrade.mockReset();
  mockUpgrade.mockResolvedValue({
    txId: 'T1',
    confirmed: true,
    falconAccountId: 'pq',
  });
  mockSendRekey.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it('routes an upgrade request to the upgrade service', async () => {
  const onNetworkSubmit = jest.fn();
  const result = await new UnifiedTransactionSigner().signTransaction(
    {
      type: 'rekey',
      account,
      pin: '123456',
      networkId: NetworkId.VOI_MAINNET,
      rekeyParams: {
        fromAddress: SOURCE,
        networkId: NetworkId.VOI_MAINNET,
        postQuantumUpgrade: { sourceAccountId: 'src' },
      },
    },
    { onNetworkSubmit }
  );

  expect(result).toEqual(
    expect.objectContaining({
      success: true,
      transactionId: 'T1',
      confirmed: true,
    })
  );
  expect(mockUpgrade).toHaveBeenCalledWith(
    expect.objectContaining({
      sourceAccountId: 'src',
      expectedSourceAddress: SOURCE,
      networkId: NetworkId.VOI_MAINNET,
      pin: '123456',
    })
  );
  expect(mockSendRekey).not.toHaveBeenCalled();
});

it('refuses an upgrade request that also names a target', async () => {
  const result = await new UnifiedTransactionSigner().signTransaction({
    type: 'rekey',
    account,
    networkId: NetworkId.VOI_MAINNET,
    rekeyParams: {
      fromAddress: SOURCE,
      rekeyToAddress: TARGET,
      networkId: NetworkId.VOI_MAINNET,
      postQuantumUpgrade: { sourceAccountId: 'src' },
    },
  });

  expect(result.success).toBe(false);
  expect(mockUpgrade).not.toHaveBeenCalled();
  expect(mockSendRekey).not.toHaveBeenCalled();
});

it('a plain rekey still needs a target', async () => {
  const result = await new UnifiedTransactionSigner().signTransaction({
    type: 'rekey',
    account,
    networkId: NetworkId.VOI_MAINNET,
    rekeyParams: { fromAddress: SOURCE, networkId: NetworkId.VOI_MAINNET },
  });
  expect(result.success).toBe(false);
  expect(mockUpgrade).not.toHaveBeenCalled();
});

it('the reverse flow never takes the upgrade path', async () => {
  const result = await new UnifiedTransactionSigner().signTransaction({
    type: 'rekey_reverse',
    account,
    networkId: NetworkId.VOI_MAINNET,
    rekeyParams: {
      fromAddress: SOURCE,
      networkId: NetworkId.VOI_MAINNET,
      postQuantumUpgrade: { sourceAccountId: 'src' },
    },
  });
  expect(result.success).toBe(false);
  expect(mockUpgrade).not.toHaveBeenCalled();
});
