/**
 * Upgrading an account to its post-quantum key by rekey, at the service:
 *
 * - the source is checked fresh (not rekeyed on the network, no live upgrade
 *   pending), Falcon must be ready, then the signer is created and read back,
 *   and the rekey targets the read-back address;
 * - the marker is on the signer before the rekey is submitted; a landed rekey
 *   clears it, a rejected or expired one clears it, a pending or unknown one
 *   keeps it;
 * - repair: an account rekeyed to the key its own phrase derives, with no
 *   record for that key, gets the record back, and never one for another
 *   address.
 *
 * The wallet service, the transaction service and the network are faked; the
 * Falcon derivation is real.
 */
import algosdk from 'algosdk';
import { makeAccount } from '@/__tests__/fixtures/algorand';
import {
  AccountMetadata,
  AccountType,
  FalconAccountMetadata,
  PendingUpgrade,
} from '@/types/wallet';
import {
  NetworkId,
  TransactionExpiredError,
  TransactionMaybeSubmittedError,
  TransactionRejectedError,
} from '@/types/network';

interface FakeWallet {
  accounts: AccountMetadata[];
}
let mockWallet: FakeWallet = { accounts: [] };
// Set to make every wallet read from then on fail.
let mockWalletReadFails = false;
const mockCreate = jest.fn();
const mockAdd = jest.fn(
  async (falconId: string, marker: PendingUpgrade): Promise<void> => {
    const record = mockWallet.accounts.find(
      (a) => a.id === falconId
    ) as FalconAccountMetadata;
    record.pendingUpgrades = [...(record.pendingUpgrades ?? []), marker];
  }
);
const mockClear = jest.fn(
  async (
    falconId: string,
    marker: Pick<PendingUpgrade, 'txId' | 'networkId' | 'sourceAddress'>
  ): Promise<void> => {
    const record = mockWallet.accounts.find(
      (a) => a.id === falconId
    ) as FalconAccountMetadata;
    record.pendingUpgrades = (record.pendingUpgrades ?? []).filter(
      (m) => m.txId !== marker.txId
    );
    if (record.pendingUpgrades.length === 0) delete record.pendingUpgrades;
  }
);
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    readWalletStrict: async () => {
      if (mockWalletReadFails) throw new Error('wallet read failed');
      return JSON.parse(JSON.stringify(mockWallet));
    },
    createFalconSignerFor: (...args: unknown[]) => mockCreate(...args),
    addPendingUpgrade: (...args: [string, PendingUpgrade]) => mockAdd(...args),
    clearPendingUpgrade: (...args: [string, PendingUpgrade]) =>
      mockClear(...args),
  },
}));

const mockSend = jest.fn();
jest.mock('@/services/transactions', () => ({
  TransactionService: {
    sendRekeyTransaction: (...args: unknown[]) => mockSend(...args),
  },
}));

const mockRekeyInfo = jest.fn();
const mockRound = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountRekeyInfo: (...args: unknown[]) =>
        mockRekeyInfo(networkId, ...args),
      getLastRound: () => mockRound(networkId),
    }),
  },
}));

const mockInspect = jest.fn();
const mockSlotAbsent = jest.fn(async (_id: string) => false);
const mockProbe = jest.fn(async (_id: string) => false);
const mockGetPrivateKey = jest.fn();
// The secure reset generation; a wipe moves it, and NaN is the wipe window.
let mockResetGen = 0;
jest.mock('@/services/secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getResetGeneration: () => mockResetGen,
    inspectSecretSlot: (...args: unknown[]) => mockInspect(...args),
    secretSlotItemsAbsent: (id: string) => mockSlotAbsent(id),
    probeSecretPresenceStrict: (id: string) => mockProbe(id),
    getPrivateKey: (...args: unknown[]) => mockGetPrivateKey(...args),
  },
}));
const mockReady = jest.fn(async () => true);
jest.mock('@/services/secure/falcon/falconReady', () => ({
  whenFalconReady: () => mockReady(),
}));

import * as falconKeys from '@/services/secure/falcon/falconKeys';
import { deriveFalcon } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  POST_QUANTUM_REKEY_COPY,
  POST_QUANTUM_REPAIR_BUSY_COPY,
  POST_QUANTUM_REPAIR_NOT_ADDED_COPY,
  POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY,
  POST_QUANTUM_REPAIR_SKIPPED_COPY,
  POST_QUANTUM_REPAIR_TWO_RECORDS_COPY,
  POST_QUANTUM_REPAIR_UNCONFIRMED_COPY,
  POST_QUANTUM_REPAIR_WATCH_KEPT_COPY,
  POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY,
  PostQuantumRefusedError,
  PostQuantumRepairUnconfirmedError,
  postQuantumAddressTakenCopy,
} from '@/services/secure/falcon/postQuantum';
import { WriteOutcomeUnknownError } from '@/services/secure/boundedWrites';
import {
  POST_QUANTUM_UPGRADE_PENDING_COPY,
  postQuantumRepairCandidate,
  restorePostQuantumSigner,
  upgradeToPostQuantum,
} from '../postQuantumUpgrade';
import {
  FALCON_SIGNER_BEING_CHANGED_COPY,
  tryLockFalconKey,
} from '../falconKeyLock';

const A = makeAccount('pq-upgrade:source');
const NET = NetworkId.VOI_MAINNET;
let F: string;

const source = (): AccountMetadata =>
  ({
    id: 'src',
    address: A.addr,
    type: AccountType.STANDARD,
    label: 'Savings',
  }) as AccountMetadata;
const falconRecord = (address = F): FalconAccountMetadata =>
  ({
    id: 'pq',
    address,
    type: AccountType.FALCON,
    scheme: 'f1',
    salt: 0,
    derivedFrom: { accountId: 'src', address: A.addr },
  }) as FalconAccountMetadata;
const markersOnSigner = () =>
  (mockWallet.accounts.find((a) => a.id === 'pq') as FalconAccountMetadata)
    ?.pendingUpgrades;

/** The send: signs (the hook runs), then the outcome. */
function sendResolving(outcome: { txId: string; confirmed: boolean }) {
  mockSend.mockImplementation(async (_params, _account, _pin, _cb, options) => {
    await options.beforeSubmit({ txId: outcome.txId, lastValid: 1100n });
    return outcome;
  });
}
function sendFailingAfterHook(cause: unknown) {
  mockSend.mockImplementation(async (_params, _account, _pin, _cb, options) => {
    await options.beforeSubmit({ txId: 'T1', lastValid: 1100n });
    const wrapped = new Error('Rekey transaction failed: something');
    wrapped.cause = cause;
    throw wrapped;
  });
}

const run = () =>
  upgradeToPostQuantum({
    sourceAccountId: 'src',
    expectedSourceAddress: A.addr,
    networkId: NET,
    pin: '123456',
  });

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
  F = deriveFalcon(A.sk.slice(0, 32)).address;
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  // Each test starts as after a wipe: nothing is remembered from another.
  mockResetGen += 1;
  mockWallet = { accounts: [source()] };
  mockWalletReadFails = false;
  mockCreate.mockReset();
  mockCreate.mockImplementation(async () => {
    const record = falconRecord();
    mockWallet.accounts.push(record);
    return { account: record, created: true };
  });
  mockAdd.mockClear();
  mockClear.mockClear();
  mockSend.mockReset();
  sendResolving({ txId: 'T1', confirmed: true });
  mockRekeyInfo.mockReset();
  mockRekeyInfo.mockResolvedValue({ isRekeyed: false });
  mockRound.mockReset();
  mockRound.mockResolvedValue(1000n);
  mockInspect.mockReset();
  mockInspect.mockResolvedValue({ state: 'key-matches', vault: 'unlocked' });
  mockSlotAbsent.mockReset();
  mockSlotAbsent.mockResolvedValue(false);
  mockProbe.mockReset();
  mockProbe.mockResolvedValue(false);
  mockGetPrivateKey.mockReset();
  mockGetPrivateKey.mockImplementation(async () => A.sk.slice());
  mockReady.mockReset();
  mockReady.mockResolvedValue(true);
});

afterEach(() => jest.restoreAllMocks());

describe('the upgrade, in order', () => {
  it('writes the marker before submitting, and a landed rekey clears it', async () => {
    let atSubmit: PendingUpgrade[] | undefined;
    mockSend.mockImplementation(
      async (_params, _account, _pin, _cb, options) => {
        await options.beforeSubmit({ txId: 'T1', lastValid: 1100n });
        atSubmit = markersOnSigner();
        return { txId: 'T1', confirmed: true };
      }
    );

    const result = await run();

    expect(atSubmit).toEqual([
      { sourceAddress: A.addr, networkId: NET, txId: 'T1', lastValid: '1100' },
    ]);
    expect(result).toEqual({
      txId: 'T1',
      confirmed: true,
      falconAccountId: 'pq',
    });
    expect(markersOnSigner()).toBeUndefined();
  });

  it('checks fresh, waits for Falcon, creates the signer, then sends A-signed to the read-back address', async () => {
    await run();

    expect(mockRekeyInfo).toHaveBeenCalledWith(NET, A.addr, true, true);
    expect(mockCreate).toHaveBeenCalledWith('src', '123456');
    expect(mockInspect).toHaveBeenCalledWith('pq', F, 'falcon');
    const [params, account, pin, , options] = mockSend.mock.calls[0];
    expect(params).toEqual(
      expect.objectContaining({
        fromAddress: A.addr,
        rekeyToAddress: F,
        networkId: NET,
        postQuantumTarget: true,
      })
    );
    expect(account).toEqual({ address: A.addr });
    expect(pin).toBe('123456');
    // A's own ed25519 key signs: no post-quantum opt-in.
    expect(options).not.toHaveProperty('allowPostQuantum');
    expect(mockRekeyInfo.mock.invocationCallOrder[0]).toBeLessThan(
      mockCreate.mock.invocationCallOrder[0]
    );
    expect(mockReady.mock.invocationCallOrder[0]).toBeLessThan(
      mockCreate.mock.invocationCallOrder[0]
    );
  });

  it('targets the address read back from storage, not the one held from creation', async () => {
    mockCreate.mockImplementation(async () => {
      mockWallet.accounts.push(falconRecord());
      // What creation hands back says another address.
      return {
        account: { ...falconRecord(), address: A.addr },
        created: true,
      };
    });

    await run();

    expect(mockSend.mock.calls[0][0].rekeyToAddress).toBe(F);
  });

  it('refuses, sending nothing, when the read-back key does not derive the record', async () => {
    mockInspect.mockResolvedValue({ state: 'key-other', vault: 'unlocked' });
    await expect(run()).rejects.toThrow();
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('a rejected rekey clears the marker and reports the rejection', async () => {
    const rejected = new TransactionRejectedError('T1', 'overspend');
    sendFailingAfterHook(rejected);
    await expect(run()).rejects.toBe(rejected);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(markersOnSigner()).toBeUndefined();
  });

  it('an expired rekey clears the marker', async () => {
    sendFailingAfterHook(new TransactionExpiredError('T1', 1100n));
    await expect(run()).rejects.toThrow();
    expect(markersOnSigner()).toBeUndefined();
  });

  it('a pending rekey keeps the marker', async () => {
    sendResolving({ txId: 'T1', confirmed: false });
    const result = await run();
    expect(result.confirmed).toBe(false);
    expect(markersOnSigner()).toEqual([
      expect.objectContaining({ txId: 'T1', lastValid: '1100' }),
    ]);
  });

  it('an outcome it cannot tell keeps the marker', async () => {
    sendFailingAfterHook(new TransactionMaybeSubmittedError());
    await expect(run()).rejects.toThrow();
    expect(markersOnSigner()).toHaveLength(1);
    expect(mockClear).not.toHaveBeenCalled();
  });

  it('a failure before signing writes no marker', async () => {
    mockSend.mockRejectedValue(new Error('Rekey transaction failed: build'));
    await expect(run()).rejects.toThrow();
    expect(mockAdd).not.toHaveBeenCalled();
  });
});

describe('the per-key lock against a delete of the signer', () => {
  /** Whether the signer's key is held by someone now. */
  const signerLocked = () => {
    const probe = tryLockFalconKey('pq');
    probe?.();
    return probe === null;
  };

  it('refuses, reading nothing back and sending nothing, while a delete holds the key', async () => {
    const release = tryLockFalconKey('pq')!;
    try {
      await expect(run()).rejects.toThrow(FALCON_SIGNER_BEING_CHANGED_COPY);
    } finally {
      release();
    }
    expect(mockCreate).toHaveBeenCalled();
    expect(mockInspect).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it('holds the key from the read-back through the marker write, and frees it before the submit', async () => {
    const seen: Record<string, boolean> = {};
    mockInspect.mockImplementation(async () => {
      seen.readBack = signerLocked();
      return { state: 'key-matches', vault: 'unlocked' };
    });
    mockAdd.mockImplementationOnce(async (falconId, marker) => {
      seen.markerWrite = signerLocked();
      const record = mockWallet.accounts.find(
        (a) => a.id === falconId
      ) as FalconAccountMetadata;
      record.pendingUpgrades = [marker];
    });
    mockSend.mockImplementation(
      async (_params, _account, _pin, _cb, options) => {
        seen.signing = signerLocked();
        await options.beforeSubmit({ txId: 'T1', lastValid: 1100n });
        seen.submit = signerLocked();
        return { txId: 'T1', confirmed: true };
      }
    );

    await run();

    expect(seen).toEqual({
      readBack: true,
      signing: true,
      markerWrite: true,
      submit: false,
    });
    expect(signerLocked()).toBe(false);
  });

  it.each([
    ['a landed rekey', () => {}],
    ['a pending rekey', () => sendResolving({ txId: 'T1', confirmed: false })],
    [
      'a failed read-back',
      () =>
        mockInspect.mockResolvedValue({
          state: 'key-other',
          vault: 'unlocked',
        }),
    ],
    [
      'a failure before signing',
      () => mockSend.mockRejectedValue(new Error('build')),
    ],
    [
      'a failed marker write',
      () => mockAdd.mockRejectedValueOnce(new Error('disk full')),
    ],
    [
      'a rejected rekey',
      () =>
        sendFailingAfterHook(new TransactionRejectedError('T1', 'overspend')),
    ],
    [
      'an outcome it cannot tell',
      () => sendFailingAfterHook(new TransactionMaybeSubmittedError()),
    ],
  ])('frees the key after %s', async (_label, arrange) => {
    arrange();
    await run().catch(() => {});
    expect(signerLocked()).toBe(false);
  });

  it('a second attempt proceeds after a refused one', async () => {
    mockInspect.mockResolvedValueOnce({
      state: 'key-other',
      vault: 'unlocked',
    });
    await expect(run()).rejects.toThrow();
    await expect(run()).resolves.toEqual(
      expect.objectContaining({ confirmed: true })
    );
  });

  it('the restore stops while a delete holds the key, and frees it after', async () => {
    mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
    const release = tryLockFalconKey('pq')!;
    try {
      // The record was created before the lock was tried: the wallet says so.
      await expect(restorePostQuantumSigner('src', NET, F)).rejects.toThrow(
        POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY
      );
    } finally {
      release();
    }
    expect(mockInspect).not.toHaveBeenCalled();

    let lockedAtReadBack: boolean | undefined;
    mockInspect.mockImplementation(async () => {
      lockedAtReadBack = signerLocked();
      return { state: 'key-matches', vault: 'unlocked' };
    });
    await expect(restorePostQuantumSigner('src', NET, F)).resolves.toEqual(
      expect.objectContaining({ id: 'pq' })
    );
    expect(lockedAtReadBack).toBe(true);
    expect(signerLocked()).toBe(false);

    mockInspect.mockResolvedValue({ state: 'key-other', vault: 'unlocked' });
    await expect(restorePostQuantumSigner('src', NET, F)).rejects.toThrow();
    expect(signerLocked()).toBe(false);
  });
});

describe('the upgrade refuses before creating anything', () => {
  it('when the source is rekeyed on this network, read fresh', async () => {
    mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
    await expect(run()).rejects.toThrow();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('when its rekey state cannot be read', async () => {
    mockRekeyInfo.mockRejectedValue(new Error('timeout'));
    await expect(run()).rejects.toThrow();
    mockRekeyInfo.mockResolvedValue({ isRekeyed: false, unavailable: true });
    await expect(run()).rejects.toThrow();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('while an earlier upgrade of it on this network is still live', async () => {
    mockWallet.accounts.push({
      ...falconRecord(),
      pendingUpgrades: [
        {
          sourceAddress: A.addr,
          networkId: NET,
          txId: 'OLD',
          lastValid: '1100',
        },
      ],
    } as FalconAccountMetadata);
    mockRound.mockResolvedValue(1100n);
    await expect(run()).rejects.toThrow(POST_QUANTUM_UPGRADE_PENDING_COPY);

    mockRound.mockRejectedValue(new Error('timeout'));
    await expect(run()).rejects.toThrow(POST_QUANTUM_UPGRADE_PENDING_COPY);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('but not once that earlier upgrade can no longer land, or is on another network', async () => {
    mockWallet.accounts.push({
      ...falconRecord(),
      pendingUpgrades: [
        {
          sourceAddress: A.addr,
          networkId: NET,
          txId: 'OLD',
          lastValid: '1100',
        },
        {
          sourceAddress: A.addr,
          networkId: NetworkId.ALGORAND_MAINNET,
          txId: 'ELSEWHERE',
          lastValid: '99999',
        },
      ],
    } as FalconAccountMetadata);
    mockCreate.mockImplementation(async () => ({
      account: falconRecord(),
      created: false,
    }));
    mockRound.mockResolvedValue(1101n);
    await expect(run()).resolves.toEqual(
      expect.objectContaining({ confirmed: true })
    );
  });

  it("when this device can't use post-quantum keys", async () => {
    mockReady.mockResolvedValue(false);
    await expect(run()).rejects.toThrow();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('for a post-quantum source', async () => {
    mockWallet = {
      accounts: [{ ...source(), type: AccountType.FALCON } as AccountMetadata],
    };
    await expect(run()).rejects.toThrow(POST_QUANTUM_REKEY_COPY);
    expect(mockRekeyInfo).not.toHaveBeenCalled();
  });

  it('for a rekeyed source whose own key is not usable', async () => {
    mockWallet = {
      accounts: [{ ...source(), type: AccountType.REKEYED } as AccountMetadata],
    };
    mockProbe.mockResolvedValue(true);
    mockGetPrivateKey.mockRejectedValue(new Error('no key'));
    await expect(run()).rejects.toThrow();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('for a source other than the one the request names', async () => {
    await expect(
      upgradeToPostQuantum({
        sourceAccountId: 'src',
        expectedSourceAddress: 'SOMEONE_ELSE',
        networkId: NET,
      })
    ).rejects.toThrow();
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe('repair', () => {
  it("is offered when the account is rekeyed to its own phrase's post-quantum key and no record holds it", async () => {
    await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(true);
    // The key it read is zeroed.
    const key = await mockGetPrivateKey.mock.results[0].value;
    expect(key.every((b: number) => b === 0)).toBe(true);
  });

  it('is not offered when a record already sits at that address', async () => {
    mockWallet.accounts.push(falconRecord());
    await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(false);
  });

  it('is not offered when the key derives another address', async () => {
    const other = algosdk.generateAccount().addr.toString();
    await expect(postQuantumRepairCandidate(source(), other)).resolves.toBe(
      false
    );
  });

  it("is not offered when the account's own key is not usable", async () => {
    const rekeyed = { ...source(), type: AccountType.REKEYED };
    mockWallet = { accounts: [rekeyed as AccountMetadata] };
    mockProbe.mockResolvedValue(true);
    mockGetPrivateKey.mockRejectedValue(new Error('no key'));
    await expect(
      postQuantumRepairCandidate(rekeyed as AccountMetadata, F)
    ).resolves.toBe(false);
  });

  describe('the answer to whether the key derives that address', () => {
    const other = () => algosdk.generateAccount().addr.toString();
    const watching = (address: string): AccountMetadata =>
      ({
        id: 'w',
        address,
        type: AccountType.WATCH,
        label: 'My Ledger',
      }) as AccountMetadata;

    it('is remembered when it is no: the next check reads no key and runs no keygen', async () => {
      // A watched controller that is not this account's post-quantum key.
      const B = other();
      mockWallet.accounts.push(watching(B));
      const derive = jest.spyOn(falconKeys, 'deriveFalcon');
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
      expect(derive).toHaveBeenCalledTimes(1);

      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
      expect(derive).toHaveBeenCalledTimes(1);

      // A rekeyed source is not even probed for its key.
      const rekeyed = { ...source(), type: AccountType.REKEYED };
      mockProbe.mockResolvedValue(true);
      await expect(
        postQuantumRepairCandidate(rekeyed as AccountMetadata, B)
      ).resolves.toBe(false);
      expect(mockProbe).not.toHaveBeenCalled();
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);
    });

    it('is not remembered when the key could not be read, or post-quantum keys were not ready', async () => {
      // The vault is locked: the key read fails.
      mockGetPrivateKey.mockRejectedValueOnce(new Error('vault locked'));
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(
        false
      );
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(true);
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(2);

      const B = other();
      mockReady.mockResolvedValueOnce(false);
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(2);
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(3);
    });

    it('when it is yes, still needs the key to read, and runs no second keygen', async () => {
      const derive = jest.spyOn(falconKeys, 'deriveFalcon');
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(true);
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(true);
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(2);
      expect(derive).toHaveBeenCalledTimes(1);
      // Every key it read is zeroed.
      for (const result of mockGetPrivateKey.mock.results) {
        const key = await result.value;
        expect(key.every((b: number) => b === 0)).toBe(true);
      }

      mockGetPrivateKey.mockRejectedValueOnce(new Error('vault locked'));
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(
        false
      );
    });

    it('is forgotten by a wipe, and neither used nor kept while one runs', async () => {
      const B = other();
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(1);

      mockResetGen += 1;
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(2);

      const gen = mockResetGen;
      mockResetGen = NaN;
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(4);
      mockResetGen = gen;
      await expect(postQuantumRepairCandidate(source(), B)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).toHaveBeenCalledTimes(5);
    });
  });

  it('restores the record for the auth address, checked fresh', async () => {
    mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
    const account = await restorePostQuantumSigner('src', NET, F);
    expect(mockRekeyInfo).toHaveBeenCalledWith(NET, A.addr, true, true);
    expect(mockCreate).toHaveBeenCalledWith('src', undefined, {
      expectedAddress: F,
    });
    expect(mockInspect).toHaveBeenCalledWith('pq', F, 'falcon');
    expect(account.address).toBe(F);
  });

  it('never creates a record when the fresh auth address is another one', async () => {
    mockRekeyInfo.mockResolvedValue({
      isRekeyed: true,
      authAddress: algosdk.generateAccount().addr.toString(),
    });
    await expect(restorePostQuantumSigner('src', NET, F)).rejects.toThrow();
    expect(mockCreate).not.toHaveBeenCalled();
  });

  describe('a record already at that address', () => {
    const watchRecord = (): AccountMetadata =>
      ({
        id: 'w',
        address: F,
        type: AccountType.WATCH,
        label: 'Watching',
      }) as AccountMetadata;

    it('is offered for a post-quantum record whose key slot is empty, read without opening it', async () => {
      mockWallet.accounts.push(falconRecord());
      mockSlotAbsent.mockResolvedValue(true);
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(true);
      expect(mockSlotAbsent).toHaveBeenCalledWith('pq');
      expect(mockInspect).not.toHaveBeenCalled();
    });

    it('is offered for one with no recorded source', async () => {
      const { derivedFrom: _drop, ...noSource } = falconRecord();
      mockWallet.accounts.push(noSource as AccountMetadata);
      mockSlotAbsent.mockResolvedValue(true);
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(true);
    });

    it('is not offered when its slot holds anything, or its read fails, and opens nothing to check', async () => {
      mockWallet.accounts.push(falconRecord());
      mockSlotAbsent.mockResolvedValue(false);
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(
        false
      );
      mockSlotAbsent.mockRejectedValue(new Error('read failed'));
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(
        false
      );
      expect(mockInspect).not.toHaveBeenCalled();
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
    });

    it('is not offered for a record made for another account', async () => {
      mockWallet.accounts.push({
        ...falconRecord(),
        derivedFrom: { accountId: 'other', address: 'OTHER' },
      } as FalconAccountMetadata);
      mockSlotAbsent.mockResolvedValue(true);
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(
        false
      );
    });

    it('is offered for a watch account at that address', async () => {
      mockWallet.accounts.push(watchRecord());
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(true);
    });

    it('is not offered for any other kind of record, or for two records', async () => {
      for (const type of [
        AccountType.STANDARD,
        AccountType.LEDGER,
        AccountType.REMOTE_SIGNER,
        AccountType.REKEYED,
      ]) {
        mockWallet = {
          accounts: [source(), { ...watchRecord(), type } as AccountMetadata],
        };
        await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(
          false
        );
      }
      mockWallet = { accounts: [source(), watchRecord(), falconRecord()] };
      mockSlotAbsent.mockResolvedValue(true);
      await expect(postQuantumRepairCandidate(source(), F)).resolves.toBe(
        false
      );
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
    });

    it('restores the key of a post-quantum record under its lock, then reads it back', async () => {
      mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
      mockWallet.accounts.push(falconRecord());
      let lockedDuringCreate = false;
      mockCreate.mockImplementation(async () => {
        const probe = tryLockFalconKey('pq');
        lockedDuringCreate = probe === null;
        probe?.();
        return { account: falconRecord(), created: false };
      });

      const account = await restorePostQuantumSigner('src', NET, F);

      expect(mockCreate).toHaveBeenCalledWith('src', undefined, {
        expectedAddress: F,
        repair: { recordId: 'pq' },
      });
      expect(lockedDuringCreate).toBe(true);
      expect(mockInspect).toHaveBeenCalledWith('pq', F, 'falcon');
      expect(account.id).toBe('pq');
      // Released afterwards.
      const after = tryLockFalconKey('pq');
      expect(after).not.toBeNull();
      after?.();
    });

    it('replaces a watch account at that address', async () => {
      mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
      mockWallet.accounts.push(watchRecord());
      mockCreate.mockImplementation(async () => {
        const record = falconRecord();
        mockWallet.accounts = [
          ...mockWallet.accounts.filter((a) => a.id !== 'w'),
          record,
        ];
        return { account: record, created: true };
      });

      const account = await restorePostQuantumSigner('src', NET, F);

      expect(mockCreate).toHaveBeenCalledWith('src', undefined, {
        expectedAddress: F,
        repair: { recordId: 'w' },
      });
      expect(account).toEqual(
        expect.objectContaining({ id: 'pq', type: AccountType.FALCON })
      );
    });

    it('refuses any other kind of record there, before reading a key', async () => {
      mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
      mockWallet.accounts.push({
        ...watchRecord(),
        type: AccountType.LEDGER,
      } as AccountMetadata);

      await expect(restorePostQuantumSigner('src', NET, F)).rejects.toThrow(
        'already in this wallet as a Ledger account'
      );
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
    });

    it('refuses two records at that address, saying so, before reading a key', async () => {
      mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
      mockWallet.accounts.push(watchRecord(), falconRecord());

      await expect(
        restorePostQuantumSigner('src', NET, F)
      ).rejects.toMatchObject({
        message: POST_QUANTUM_REPAIR_TWO_RECORDS_COPY,
      });
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockGetPrivateKey).not.toHaveBeenCalled();
    });

    it('refuses while a delete holds the key, saying nothing was changed', async () => {
      mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
      mockWallet.accounts.push(falconRecord());
      const release = tryLockFalconKey('pq')!;
      try {
        await expect(
          restorePostQuantumSigner('src', NET, F)
        ).rejects.toMatchObject({ message: POST_QUANTUM_REPAIR_BUSY_COPY });
        expect(mockCreate).not.toHaveBeenCalled();
      } finally {
        release();
      }
    });

    it('passes a refusal made before any write on unchanged, reading nothing more', async () => {
      mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
      mockWallet.accounts.push(falconRecord());
      const refusal = new PostQuantumRefusedError(
        'Refused. Nothing was changed.'
      );
      mockCreate.mockRejectedValue(refusal);

      await expect(restorePostQuantumSigner('src', NET, F)).rejects.toBe(
        refusal
      );
      expect(mockSlotAbsent).not.toHaveBeenCalled();
    });
  });

  describe('a failed restore, reported from the wallet read after it', () => {
    type Path = 'missing' | 'falcon' | 'watch';
    const PATHS: Path[] = ['missing', 'falcon', 'watch'];
    const watchRecord = (): AccountMetadata =>
      ({ id: 'w', address: F, type: AccountType.WATCH }) as AccountMetadata;
    /** The wallet before the restore, for each path. */
    function startFrom(path: Path) {
      mockRekeyInfo.mockResolvedValue({ isRekeyed: true, authAddress: F });
      mockWallet = { accounts: [source()] };
      if (path === 'falcon') mockWallet.accounts.push(falconRecord());
      if (path === 'watch') mockWallet.accounts.push(watchRecord());
    }
    /** What the restore's create leaves at F, before it throws or returns. */
    function leaveAtF(...records: AccountMetadata[]) {
      mockWallet.accounts = [
        ...mockWallet.accounts.filter((a) => a.address !== F),
        ...records,
      ];
    }
    async function failsWith(copy: string) {
      const error = await restorePostQuantumSigner('src', NET, F).then(
        () => {
          throw new Error('the restore succeeded');
        },
        (e: unknown) => e as Error
      );
      expect(error.message).toBe(copy);
      expect(error.message).not.toMatch(/Nothing was sent/);
      // The key's lock is released whatever the failure.
      const after = tryLockFalconKey('pq');
      expect(after).not.toBeNull();
      after?.();
    }

    it('a write with an unknown outcome reads as unconfirmed, whatever the wallet shows', async () => {
      for (const path of PATHS) {
        startFrom(path);
        mockSlotAbsent.mockClear();
        mockCreate.mockImplementation(async () => {
          leaveAtF(falconRecord());
          throw new WriteOutcomeUnknownError(true, 'create');
        });
        await failsWith(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);
        expect(mockSlotAbsent).not.toHaveBeenCalled();
      }
    });

    it('a failure that leaves one post-quantum record there with its slot filled reads as saved, unchecked', async () => {
      for (const path of PATHS) {
        startFrom(path);
        // As a journal write failing after the record's metadata committed.
        mockCreate.mockImplementation(async () => {
          leaveAtF(falconRecord());
          throw new Error('journal write failed');
        });
        mockSlotAbsent.mockResolvedValue(false);
        await failsWith(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY);
        expect(mockSlotAbsent).toHaveBeenLastCalledWith('pq');
      }
    });

    it('a read-back that fails after the key was written reads as saved, unchecked', async () => {
      for (const path of PATHS) {
        startFrom(path);
        mockCreate.mockImplementation(async () => {
          leaveAtF(falconRecord());
          return { account: falconRecord(), created: path !== 'falcon' };
        });
        // The app locked during the restore: the slot reads, but won't open.
        mockInspect.mockResolvedValue({
          state: 'occupied-unreadable',
          vault: 'locked',
        });
        mockSlotAbsent.mockResolvedValue(false);
        await failsWith(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY);
      }
    });

    it('a read-back that reads a key of another address reads from the wallet too', async () => {
      startFrom('missing');
      const other = algosdk.generateAccount().addr.toString();
      mockWallet.accounts.push({ ...falconRecord(other), id: 'pq2' });
      mockCreate.mockImplementation(async () => {
        leaveAtF(falconRecord());
        return {
          account: { ...falconRecord(other), id: 'pq2' },
          created: true,
        };
      });
      await failsWith(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY);
    });

    it('a create that names another record than the one locked reads from the wallet', async () => {
      startFrom('falcon');
      mockCreate.mockResolvedValue({
        account: { ...falconRecord(), id: 'pq2' },
        created: false,
      });
      mockSlotAbsent.mockResolvedValue(true);
      await failsWith(POST_QUANTUM_REPAIR_NOT_ADDED_COPY);
    });

    it('a read-back lock held elsewhere after the create reads as saved, unchecked', async () => {
      startFrom('missing');
      let held: (() => void) | null = null;
      mockCreate.mockImplementation(async () => {
        leaveAtF(falconRecord());
        held = tryLockFalconKey('pq');
        return { account: falconRecord(), created: true };
      });
      const error = await restorePostQuantumSigner('src', NET, F).catch(
        (e: Error) => e
      );
      expect((error as Error).message).toBe(
        POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY
      );
      expect(held).not.toBeNull();
      held!();
    });

    it('a post-quantum record there whose slot is still empty reads as not added', async () => {
      for (const path of ['missing', 'falcon'] as Path[]) {
        startFrom(path);
        mockCreate.mockImplementation(async () => {
          // A record that came in a race, or the one there all along.
          leaveAtF(falconRecord());
          throw new Error('key read failed');
        });
        mockSlotAbsent.mockResolvedValue(true);
        await failsWith(POST_QUANTUM_REPAIR_NOT_ADDED_COPY);
      }
    });

    it('a watch account there reads as kept, never with import advice', async () => {
      startFrom('watch');
      mockCreate.mockRejectedValue(new Error('delete failed'));
      await failsWith(POST_QUANTUM_REPAIR_WATCH_KEPT_COPY);

      // One that arrived between the restore's read and the create's.
      startFrom('missing');
      mockCreate.mockImplementation(async () => {
        leaveAtF(watchRecord());
        throw new Error(postQuantumAddressTakenCopy(AccountType.WATCH));
      });
      await failsWith(POST_QUANTUM_REPAIR_WATCH_KEPT_COPY);
    });

    it('nothing there reads as removed after replacing a watch account, and as not added otherwise', async () => {
      startFrom('watch');
      mockCreate.mockImplementation(async () => {
        leaveAtF();
        throw new Error('create failed');
      });
      await failsWith(POST_QUANTUM_REPAIR_WATCH_REMOVED_COPY);

      for (const path of ['missing', 'falcon'] as Path[]) {
        startFrom(path);
        mockCreate.mockImplementation(async () => {
          leaveAtF();
          throw new Error('create failed');
        });
        await failsWith(POST_QUANTUM_REPAIR_NOT_ADDED_COPY);
      }
    });

    it('anything else there, or a read that fails, reads as unconfirmed', async () => {
      startFrom('watch');
      mockCreate.mockImplementation(async () => {
        leaveAtF(watchRecord(), falconRecord());
        throw new Error('create failed');
      });
      await failsWith(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);

      startFrom('missing');
      mockCreate.mockImplementation(async () => {
        leaveAtF({
          ...watchRecord(),
          type: AccountType.LEDGER,
        } as AccountMetadata);
        throw new Error('create failed');
      });
      await failsWith(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);

      startFrom('missing');
      mockCreate.mockImplementation(async () => {
        mockWalletReadFails = true;
        throw new Error('create failed');
      });
      await failsWith(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);
      mockWalletReadFails = false;

      startFrom('falcon');
      mockCreate.mockRejectedValue(new Error('create failed'));
      mockSlotAbsent.mockRejectedValue(new Error('slot read failed'));
      await failsWith(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);
    });

    it('a key put back that read back as not this key reads as unconfirmed, not from the filled slot', async () => {
      startFrom('falcon');
      mockCreate.mockImplementation(async () => {
        throw new PostQuantumRepairUnconfirmedError('read back as another key');
      });
      mockSlotAbsent.mockResolvedValue(false);
      mockSlotAbsent.mockClear();
      await failsWith(POST_QUANTUM_REPAIR_UNCONFIRMED_COPY);
      expect(mockSlotAbsent).not.toHaveBeenCalled();
    });

    it('the filled-slot copy says what is known, never that the restore saved the key', () => {
      expect(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY).toMatch(
        /no longer empty/
      );
      expect(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY).toMatch(
        /couldn't check what it holds/
      );
      expect(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY).toMatch(
        /Unlock the app if it's locked, then check this account/
      );
      expect(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY).not.toMatch(
        /saved|added|restored|is back/i
      );
    });

    it('the skipped copy says to reopen the app if it keeps happening', () => {
      expect(POST_QUANTUM_REPAIR_SKIPPED_COPY).toMatch(/Try again\./);
      expect(POST_QUANTUM_REPAIR_SKIPPED_COPY).toMatch(
        /If this keeps happening, close and reopen the app\./
      );
    });

    it('a plain error carrying refusal copy is still read from the wallet', async () => {
      startFrom('falcon');
      mockCreate.mockImplementation(async () => {
        throw new Error('Something. Nothing was changed.');
      });
      mockSlotAbsent.mockResolvedValue(false);
      await failsWith(POST_QUANTUM_REPAIR_SAVED_UNCHECKED_COPY);
    });
  });
});
