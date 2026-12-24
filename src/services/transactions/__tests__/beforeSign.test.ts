/**
 * sendTransaction's `beforeSign`: it sees the exact transactions that are then
 * signed, once, before any signing, and its refusal reaches the caller as it
 * was thrown. And its `beforeSubmit`, which the submit waits for. The build is
 * real; the network and the signer are faked.
 */
import algosdk from 'algosdk';
import { makeAccount, paymentTxn } from '@/__tests__/fixtures/algorand';
import {
  NetworkChangedError,
  setActiveNetworkResolver,
} from '@/services/network/activeNetwork';
import { LedgerAppNotOpenError } from '@/types/wallet';
import { NetworkId } from '@/types/network';

const mockSubmit = jest.fn();
jest.mock('@/services/network', () => {
  const svc = {
    submitTransaction: (...args: unknown[]) => mockSubmit(...args),
    getCurrentNetworkId: () => 'voi-mainnet',
    getSuggestedParams: async () => ({
      flatFee: false,
      fee: 0n,
      minFee: 1000n,
      firstValid: 1n,
      lastValid: 1001n,
      genesisID: 'voi-test-v1',
      genesisHash: new Uint8Array(32).fill(1),
    }),
  };
  return {
    __esModule: true,
    networkService: svc,
    NetworkService: { getInstance: () => svc },
  };
});
const mockSign = jest.fn();
const mockSigningInfo = jest.fn();
jest.mock('@/services/secure/keyManager', () => ({
  __esModule: true,
  SecureKeyManager: {
    signTransaction: (...args: unknown[]) => mockSign(...args),
    getSigningInfo: () => mockSigningInfo(),
    getLedgerSigningInfo: async () => null,
    resolveSigningRoute: async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    }),
  },
}));
jest.mock('@/services/mimir', () => ({ __esModule: true, default: {} }));
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('@/store/walletStore', () => ({
  useWalletStore: { getState: () => ({}) },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {
    getConnectedDevice: () => null,
    getDevices: () => [],
  },
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/security/transactionTracker', () => ({
  TransactionTracker: { recordTransaction: async () => {} },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {},
}));

import {
  TransactionService,
  type TransactionParams,
} from '@/services/transactions';
import { toUnsettledTransactionAlert } from '@/utils/errorMapping';

const SENDER = makeAccount('before-sign:sender');
const RECEIVER = makeAccount('before-sign:receiver');
const ACCOUNT = { address: SENDER.addr, type: 'standard' } as never;

/** A different note each time, so no transaction comes from the cache. */
let notes = 0;
const payment = (): TransactionParams => ({
  from: SENDER.addr,
  to: RECEIVER.addr,
  amount: 5,
  assetType: 'voi',
  note: `note ${notes++}`,
  networkId: NetworkId.VOI_MAINNET,
});
const send = (
  params: TransactionParams,
  beforeSign?: (txns: algosdk.Transaction[]) => void
) =>
  TransactionService.sendTransaction(params, ACCOUNT, '1234', undefined, {
    beforeSign,
  });
const signed = () =>
  mockSign.mock.calls.map(([txn]) => txn as algosdk.Transaction);

let notifyFailure: jest.SpyInstance;
beforeEach(() => {
  setActiveNetworkResolver(() => NetworkId.VOI_MAINNET);
  mockSubmit.mockReset().mockResolvedValue({ txId: 'TX', confirmed: true });
  mockSign.mockReset().mockResolvedValue(new Uint8Array([1]));
  mockSigningInfo.mockReset().mockResolvedValue(null);
  for (const level of ['log', 'warn', 'error'] as const)
    jest.spyOn(console, level).mockImplementation(() => {});
  const service = TransactionService as any;
  jest.spyOn(service, 'delay').mockResolvedValue(undefined);
  jest
    .spyOn(service, 'notifyTransactionSuccess')
    .mockImplementation(() => undefined);
  notifyFailure = jest
    .spyOn(service, 'notifyTransactionFailure')
    .mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

it('is given the built transaction, which is then signed', async () => {
  const beforeSign = jest.fn(() => {
    expect(mockSigningInfo).not.toHaveBeenCalled();
    expect(mockSign).not.toHaveBeenCalled();
  });
  await expect(send(payment(), beforeSign)).resolves.toEqual({
    txId: 'TX',
    confirmed: true,
  });

  expect(beforeSign).toHaveBeenCalledTimes(1);
  const [given] = beforeSign.mock.calls[0] as unknown as [
    algosdk.Transaction[],
  ];
  expect(given).toHaveLength(1);
  expect(given[0].payment?.amount).toBe(5n);
  expect(signed()).toHaveLength(1);
  expect(signed()[0]).toBe(given[0]);
});

it('is given every transaction of a group', async () => {
  const transactions = [
    paymentTxn(SENDER.addr, { amount: 1 }),
    paymentTxn(SENDER.addr, { amount: 2 }),
  ];
  const beforeSign = jest.fn();
  await send(
    {
      ...payment(),
      assetType: 'arc200',
      contractId: 7,
      preparedGroup: { transactions, txnBytes: [] } as never,
    },
    beforeSign
  );

  expect(beforeSign).toHaveBeenCalledTimes(1);
  const [given] = beforeSign.mock.calls[0] as [algosdk.Transaction[]];
  expect(given).toHaveLength(2);
  expect(signed()).toHaveLength(2);
  signed().forEach((txn, i) => {
    expect(txn).toBe(transactions[i]);
    expect(txn).toBe(given[i]);
  });
});

it('runs once, and a retried signature signs the same transaction', async () => {
  mockSign.mockRejectedValueOnce(new LedgerAppNotOpenError());
  const beforeSign = jest.fn();
  await send(payment(), beforeSign);

  expect(beforeSign).toHaveBeenCalledTimes(1);
  const [[given]] = beforeSign.mock.calls[0] as [algosdk.Transaction[]];
  expect(signed()).toHaveLength(2);
  for (const txn of signed()) expect(txn).toBe(given);
});

it.each([
  ['an error', () => new Error('Not this one')],
  ['an error that reads as a user rejection', () => new Error('User rejected')],
  [
    'an error of its own type',
    () => new (class OwnError extends Error {})('Not this one'),
  ],
])(
  'stops the send with %s it throws, and nothing is signed',
  async (_l, make) => {
    const refusal = make();
    const error = await send(payment(), () => {
      throw refusal;
    }).catch((e: unknown) => e);

    expect(error).toBe(refusal);
    expect(toUnsettledTransactionAlert(error)).toBeUndefined();
    expect(mockSigningInfo).not.toHaveBeenCalled();
    expect(mockSign).not.toHaveBeenCalled();
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(notifyFailure).not.toHaveBeenCalled();
  }
);

it('changes nothing for a send without it', async () => {
  await expect(send(payment())).resolves.toEqual({
    txId: 'TX',
    confirmed: true,
  });
  mockSign.mockRejectedValue(new Error('no key'));
  await expect(send(payment())).rejects.toThrow(/^Transaction failed: /);
  expect(notifyFailure).toHaveBeenCalledTimes(1);
});

describe('beforeSubmit', () => {
  const steps: string[] = [];
  let active: string;
  beforeEach(() => {
    steps.length = 0;
    active = NetworkId.VOI_MAINNET;
    setActiveNetworkResolver(() => {
      steps.push('network');
      return active;
    });
    mockSign.mockImplementation(async () => {
      steps.push('sign');
      return new Uint8Array([1]);
    });
    mockSubmit.mockImplementation(async () => {
      steps.push('submit');
      return { txId: 'TX', confirmed: true };
    });
  });
  const run = (beforeSubmit?: () => Promise<void>, signal?: AbortSignal) =>
    TransactionService.sendTransaction(
      payment(),
      ACCOUNT,
      '1234',
      { onNetworkSubmit: () => void steps.push('onNetworkSubmit') },
      {
        beforeSign: () => void steps.push('beforeSign'),
        ...(beforeSubmit ? { beforeSubmit } : {}),
        signal,
      }
    );
  /** The steps from the check before signing on. */
  const fromSigning = () => steps.slice(steps.indexOf('beforeSign'));

  it('changes nothing for a send without it', async () => {
    await run();
    expect(fromSigning()).toEqual([
      'beforeSign',
      'sign',
      'network',
      'onNetworkSubmit',
      'network',
      'submit',
    ]);
  });

  it('is waited for after signing, before the last checks', async () => {
    await run(async () => {
      steps.push('beforeSubmit');
      await new Promise((resolve) => setTimeout(resolve, 0));
      steps.push('saved');
    });
    expect(fromSigning()).toEqual([
      'beforeSign',
      'sign',
      'beforeSubmit',
      'saved',
      'network',
      'onNetworkSubmit',
      'network',
      'submit',
    ]);
  });

  it.each([
    ['an error', () => new Error('Not saved')],
    [
      'an error that reads as a user rejection',
      () => new Error('User rejected'),
    ],
  ])('stops the send with %s, as it was thrown', async (_l, make) => {
    const refusal = make();
    const error = await run(() => Promise.reject(refusal)).catch((e) => e);
    expect(error).toBe(refusal);
    expect(steps).not.toContain('onNetworkSubmit');
    expect(mockSubmit).not.toHaveBeenCalled();
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it('a cancel while it runs stops the send', async () => {
    const controller = new AbortController();
    const error = await run(
      async () => controller.abort(),
      controller.signal
    ).catch((e) => e);
    expect(error.message).toBe('Signing cancelled');
    expect(mockSubmit).not.toHaveBeenCalled();
  });

  it('a network switch while it runs stops the send', async () => {
    const error = await run(async () => {
      active = NetworkId.ALGORAND_MAINNET;
    }).catch((e) => e);
    expect(error).toBeInstanceOf(NetworkChangedError);
    expect(steps).not.toContain('onNetworkSubmit');
    expect(mockSubmit).not.toHaveBeenCalled();
  });
});
