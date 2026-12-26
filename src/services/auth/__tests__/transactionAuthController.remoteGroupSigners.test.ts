// A QR signing request names a signer for every transaction, not only the
// first: each one is resolved from that transaction's own sender. The request,
// the batch plan and the response checks are the real ones, with real keys.

jest.mock('expo-local-authentication', () => ({
  __esModule: true,
  hasHardwareAsync: jest.fn(async () => true),
  isEnrolledAsync: jest.fn(async () => true),
  authenticateAsync: jest.fn(),
}));
jest.mock('@/services/messaging/keyDerivation', () => ({
  clearMessagingKeyCache: jest.fn(),
}));
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: { clearPrivateKeyCache: jest.fn() },
}));
jest.mock('@/services/secure/biometricUnlock', () => ({
  unlockVaultWithBiometrics: jest.fn(),
}));
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: {
    getSigningInfo: jest.fn(),
    resolveSigningRoute: jest.fn(async (address: string) => ({
      kind: 'software',
      signingAddress: address,
    })),
  },
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: jest.fn() },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: { on: jest.fn(), off: jest.fn() },
}));
jest.mock('@/services/ledger/algorand', () => ({
  ledgerAlgorandService: {},
  LedgerAlgorandService: {},
}));
jest.mock('@/store/walletStore', () => ({ getRekeyStateStrict: jest.fn() }));
jest.mock('@/services/network', () => ({
  NetworkService: { getInstance: jest.fn() },
}));
jest.mock('@/services/transactions', () => ({
  TransactionService: {
    buildTransaction: jest.fn(),
    forgetSubmittedTransaction: jest.fn(),
  },
}));

import algosdk from 'algosdk';
import {
  arc200TransferTxn,
  makeAccount,
  paymentTxn,
  SUGGESTED_PARAMS,
  type TestAccount,
} from '@/__tests__/fixtures/algorand';
import {
  DEFAULT_NETWORK_ID,
  NETWORK_CONFIGURATIONS,
} from '@/services/network/config';
import { NetworkService } from '@/services/network';
import { setActiveNetworkResolver } from '@/services/network/activeNetwork';
import { RemoteSignerService } from '@/services/remoteSigner';
import { SecureKeyManager } from '@/services/secure/keyManager';
import { TransactionService } from '@/services/transactions';
import { MultiAccountWalletService } from '@/services/wallet';
import { getRekeyStateStrict } from '@/store/walletStore';
import { NetworkId } from '@/types/network';
import type { RemoteSignerRequest } from '@/types/remoteSigner';
import { AccountType } from '@/types/wallet';
import { TransactionAuthController } from '../transactionAuthController';

// Not the default network, so a lookup on the wrong one shows.
const NET = NetworkId.ALGORAND_MAINNET;
const rekeyed = makeAccount('remote-group-rekeyed');
const otherRekeyed = makeAccount('remote-group-other-rekeyed');
const airgap = makeAccount('remote-group-airgap');
const direct = makeAccount('remote-group-direct');

const suggestedParams = {
  ...SUGGESTED_PARAMS,
  genesisID: NETWORK_CONFIGURATIONS[NET].genesisId,
  genesisHash: new Uint8Array(
    Buffer.from(NETWORK_CONFIGURATIONS[NET].genesisHash, 'base64')
  ),
};
const pay = (sender: TestAccount, amount = 1) =>
  paymentTxn(sender.addr, { amount, suggestedParams });
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
/** An ARC-200 send with the storage payment it needs. */
const arc200Group = () =>
  algosdk.assignGroupID([
    pay(rekeyed, 28500),
    arc200TransferTxn(rekeyed.addr, direct.addr, 5n, { suggestedParams }),
  ]);

/** On-chain auth address by sender; a sender that isn't here isn't rekeyed. */
let authOf: Record<string, string>;
const submitTransaction = jest.fn(async (_txns: unknown) => ({
  txId: 'tx',
  confirmed: true,
}));
const lookup = jest.mocked(getRekeyStateStrict);
const createSigningRequest = jest.spyOn(
  RemoteSignerService,
  'createSigningRequest'
);

const rekeyState: typeof getRekeyStateStrict = async (address) => ({
  status: 'loaded',
  isRekeyed: address in authOf,
  authAddress: authOf[address],
  canSign: true,
});

beforeEach(() => {
  setActiveNetworkResolver(() => NET);
  authOf = { [rekeyed.addr]: airgap.addr, [otherRekeyed.addr]: direct.addr };
  lookup.mockImplementation(rekeyState);
  (SecureKeyManager.getSigningInfo as jest.Mock).mockImplementation(
    async (address: string) => ({ signingAddress: authOf[address] ?? address })
  );
  (MultiAccountWalletService.getAllAccounts as jest.Mock).mockResolvedValue([
    { address: airgap.addr, type: AccountType.REMOTE_SIGNER },
    { address: direct.addr, type: AccountType.REMOTE_SIGNER },
  ]);
  (NetworkService.getInstance as jest.Mock).mockReturnValue({
    getCurrentNetworkId: () => DEFAULT_NETWORK_ID,
    getAccountRekeyInfo: async (address: string) => ({
      isRekeyed: address in authOf,
      authAddress: authOf[address],
    }),
    submitTransaction,
  });
});

afterEach(() => setActiveNetworkResolver(() => DEFAULT_NETWORK_ID));

/** Starts an in-app batch from `account` and runs it up to the QR request. */
async function startBatch(
  account: TestAccount,
  txns: algosdk.Transaction[],
  controller = new TransactionAuthController()
) {
  await controller.initializeSigningFlow({
    type: 'batch_transaction',
    networkId: NET,
    account: { address: account.addr, type: AccountType.REKEYED },
    walletConnectParams: {
      transactions: txns.map((txn) => ({ txn: base64(txn.toByte()) })),
      reviewedSigners: [...new Set(txns.map((txn) => txn.sender.toString()))],
      sessionBinding: null,
    },
  } as never);
  return controller;
}

/** Signs as the signer device does: `a || s` names the key it must hold. */
function signOnDevice(request: RemoteSignerRequest, held: TestAccount[]) {
  const signed = request.txns.map(({ a, b, s }) => {
    const key = held.find((account) => account.addr === (a || s));
    if (!key) throw new Error(`Missing Keys: ${a || s}`);
    return algosdk
      .decodeUnsignedTransaction(Buffer.from(b, 'base64'))
      .signTxn(key.sk);
  });
  return RemoteSignerService.createSuccessResponse(request.id, signed);
}

/** The entries as the signer device reads them from the QR code. */
const wireTxns = (controller: TransactionAuthController) =>
  JSON.parse(JSON.stringify(controller.getRemoteSignerRequest()!.txns));

describe('a group from one rekeyed sender', () => {
  it('names the auth address for every transaction', async () => {
    const controller = await startBatch(rekeyed, arc200Group());
    const { txns } = controller.getRemoteSignerRequest()!;
    expect(txns.map((txn) => txn.a)).toEqual([airgap.addr, airgap.addr]);
    expect(txns.map((txn) => txn.a || txn.s)).toEqual([
      airgap.addr,
      airgap.addr,
    ]);
  });

  it('is signed by the device and completes as a batch', async () => {
    const group = arc200Group();
    const controller = await startBatch(rekeyed, group);
    await controller.processRemoteSignerResponse(
      signOnDevice(controller.getRemoteSignerRequest()!, [airgap])
    );
    expect(controller.getState().error).toBeNull();
    expect(controller.getState().state).toBe('completed');
    expect(controller.getState().result).toEqual({
      success: true,
      signedTransactions: group.map((txn) => base64(txn.signTxn(airgap.sk))),
    });
  });

  it('is signed by the device and submitted as an ARC-200 send', async () => {
    const group = arc200Group();
    (TransactionService.buildTransaction as jest.Mock).mockResolvedValue({
      transactions: group,
    });
    const controller = new TransactionAuthController();
    await controller.initializeSigningFlow({
      type: 'arc200_transfer',
      account: { address: rekeyed.addr, type: AccountType.REKEYED },
      transferParams: { networkId: NET },
    } as never);
    await controller.processRemoteSignerResponse(
      signOnDevice(controller.getRemoteSignerRequest()!, [airgap])
    );
    expect(controller.getState().state).toBe('completed');
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    const sent = submitTransaction.mock.calls[0][0] as Uint8Array[];
    expect(sent.map(base64)).toEqual(
      group.map((txn) => base64(txn.signTxn(airgap.sk)))
    );
  });
});

describe('a group with two senders', () => {
  it.each([
    ['the rekeyed account', rekeyed, direct, [airgap.addr, undefined]],
    ['the direct airgap account', direct, rekeyed, [undefined, airgap.addr]],
    [
      'an account rekeyed to another signer',
      otherRekeyed,
      rekeyed,
      [direct.addr, airgap.addr],
    ],
  ])(
    'names each entry its own signer when %s starts it',
    async (_name, first, second, auth) => {
      const group = algosdk.assignGroupID([pay(first), pay(second)]);
      const controller = await startBatch(first, group);
      const request = controller.getRemoteSignerRequest()!;
      expect(request.txns.map((txn) => txn.a)).toEqual(auth);
      expect(request.txns.map((txn) => txn.a || txn.s)).toEqual([
        auth[0] ?? first.addr,
        auth[1] ?? second.addr,
      ]);
      await controller.processRemoteSignerResponse(
        signOnDevice(request, [airgap, direct])
      );
      expect(controller.getState().state).toBe('completed');
      expect(controller.getState().result?.signedTransactions).toHaveLength(2);
    }
  );
});

describe('the lookups', () => {
  it('a failure for the second sender only ends the flow with no QR code', async () => {
    lookup.mockImplementation(async (address, networkId) => {
      if (address === rekeyed.addr) throw new Error('offline');
      return rekeyState(address, networkId);
    });
    const controller = await startBatch(
      direct,
      algosdk.assignGroupID([pay(direct), pay(rekeyed)])
    );
    expect(controller.getState()).toMatchObject({
      state: 'error',
      remoteSignerStatus: 'error',
      remoteSignerError: 'offline',
    });
    expect(controller.getRemoteSignerRequest()).toBeNull();
    expect(controller.hasEnteredSigner()).toBe(false);
  });

  it.each(['finish', 'fail'])(
    'publish nothing onto the next flow when they %s after a replacement',
    async (outcome) => {
      let release!: () => void;
      let entered!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const started = new Promise<void>((resolve) => (entered = resolve));
      lookup.mockImplementation(async (address, networkId) => {
        entered();
        await gate;
        if (outcome === 'fail') throw new Error('offline');
        return rekeyState(address, networkId);
      });
      const controller = new TransactionAuthController();
      const first = startBatch(
        rekeyed,
        algosdk.assignGroupID([pay(rekeyed), pay(direct)]),
        controller
      );
      await started;
      lookup.mockImplementation(rekeyState);
      await startBatch(direct, [pay(direct, 2)], controller);
      const state = controller.getState();
      const request = controller.getRemoteSignerRequest();
      expect(request?.txns).toHaveLength(1);
      release();
      await first;
      expect(controller.getState()).toEqual(state);
      expect(controller.getRemoteSignerRequest()).toBe(request);
      // The replaced flow builds no request at all.
      expect(createSigningRequest).toHaveBeenCalledTimes(1);
    }
  );

  it('run once for one sender in many transactions', async () => {
    const group = algosdk.assignGroupID(
      [1, 2, 3, 4].map((n) => pay(direct, n))
    );
    const controller = await startBatch(direct, group);
    expect(controller.getRemoteSignerRequest()!.txns).toHaveLength(4);
    expect(lookup.mock.calls).toEqual([[direct.addr, NET]]);
  });

  it('run once per sender when two senders alternate', async () => {
    const group = algosdk.assignGroupID(
      [rekeyed, direct, rekeyed, direct].map((sender, i) => pay(sender, i))
    );
    const controller = await startBatch(rekeyed, group);
    expect(
      controller.getRemoteSignerRequest()!.txns.map((txn) => txn.a || txn.s)
    ).toEqual([airgap.addr, direct.addr, airgap.addr, direct.addr]);
    expect(lookup.mock.calls).toEqual([
      [rekeyed.addr, NET],
      [direct.addr, NET],
    ]);
  });
});

describe('payloads that stay as they were', () => {
  it('a single transaction from a rekeyed account', async () => {
    const txn = pay(rekeyed);
    const controller = await startBatch(rekeyed, [txn]);
    expect(wireTxns(controller)).toEqual([
      { i: 0, b: base64(txn.toByte()), s: airgap.addr, a: airgap.addr },
    ]);
  });

  it('a single transaction from an account that is not rekeyed', async () => {
    const txn = pay(direct);
    const controller = await startBatch(direct, [txn]);
    expect(wireTxns(controller)).toEqual([
      { i: 0, b: base64(txn.toByte()), s: direct.addr },
    ]);
  });

  it('a group from an account that is not rekeyed', async () => {
    const group = algosdk.assignGroupID([pay(direct, 1), pay(direct, 2)]);
    const controller = await startBatch(direct, group);
    expect(wireTxns(controller)).toEqual(
      group.map((txn, i) => ({
        i,
        b: base64(txn.toByte()),
        s: direct.addr,
      }))
    );
  });
});
