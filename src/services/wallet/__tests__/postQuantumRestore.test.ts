/**
 * Importing what a phrase resolved to: A and/or F in order, the duplicate
 * rule (refuse only when every planned address is already here), a partial
 * success when F fails after A, the background scan for F, and the offers
 * (accounts rekeyed to F through importAuthAccount, after F is imported).
 */
const mockCalls: string[] = [];
const mockImportAuth = jest.fn(
  async (req: { authAccount: { address: string } }) => {
    mockCalls.push(`importAuthAccount:${req.authAccount.address}`);
    return { id: 'auth', address: req.authAccount.address };
  }
);
const mockAddWatch = jest.fn(async (req: { address: string }) => ({
  id: 'watch',
  address: req.address,
}));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {},
}));
// The wallet's record at F's address, when an import says it is there.
const mockReadWallet = jest.fn(async () => ({
  accounts: [{ address: 'F_ADDRESS', type: 'falcon' }],
}));
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: {
    importAuthAccount: (req: never) => mockImportAuth(req),
    addWatchAccount: (req: never) => mockAddWatch(req),
    readWalletStrict: () => mockReadWallet(),
  },
}));
const mockStartScan = jest.fn(async (_t: unknown) => null);
const mockCancelScans = jest.fn();
jest.mock('@/services/wallet/postQuantumScan', () => ({
  startBackgroundSaltScan: (t: unknown) => mockStartScan(t),
  cancelBackgroundSaltScans: () => mockCancelScans(),
}));

import { NetworkId } from '@/types/network';
import { AccountExistsError, type NetworkAuthAccount } from '@/types/wallet';
import type { NonCanonicalPQAddress } from '@/services/secure/falcon/saltScan';
import type { PhraseResolution } from '../phraseResolve';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';
import { runWipeResets } from '@/services/wipe/gate';
import {
  addLegacyWatch,
  addRekeyedOffer,
  addScanHitWatch,
  importResolvedPhrase,
  dropPhraseResolution,
  parkPhraseResolution,
  peekPhraseResolution,
  type PhraseImporters,
} from '../postQuantumRestore';
import { RekeyedKeyRepairError } from '../rekeyedKeyRepairError';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const PK = new Uint8Array([9, 9, 9]);
const OFFER: NetworkAuthAccount = {
  address: 'REKEYED_ADDRESS',
  authAddress: 'F_ADDRESS',
  networkId: ALGO,
  networkName: 'Algorand',
  existsInWallet: false,
};

function resolution(extra: Partial<PhraseResolution> = {}): PhraseResolution {
  const none = { status: 'no-state' as const };
  return {
    standard: {
      address: 'A_ADDRESS',
      byNetwork: { [VOI]: none, [ALGO]: none },
    },
    postQuantum: {
      address: 'F_ADDRESS',
      salt: 5,
      byNetwork: { [VOI]: none, [ALGO]: none },
    },
    postQuantumUnavailable: false,
    discoveryFailed: false,
    rekeyedOffers: [OFFER],
    legacy: {
      address: 'LEGACY_ADDRESS' as NonCanonicalPQAddress,
      status: 'state',
      controls: [],
    },
    decision: { kind: 'import', plan: 'both', why: 'both-have-state' },
    ...extra,
  };
}

function importers(
  over: Partial<PhraseImporters> = {}
): PhraseImporters & { [k: string]: jest.Mock } {
  return {
    importStandard: jest.fn(async (req: { label?: string }) => {
      mockCalls.push(`standard:${req.label ?? ''}`);
      return { id: 'a-id', address: 'A_ADDRESS' };
    }),
    importPostQuantum: jest.fn(async (req: { label?: string }) => {
      mockCalls.push(`post-quantum:${req.label ?? ''}`);
      return {
        account: { id: 'f-id', address: 'F_ADDRESS', salt: 5 } as never,
        publicKey: PK,
      };
    }),
    // No rekeyed record at the address, unless a test says so.
    repairRekeyed: jest.fn(async () => null),
    ...over,
  } as never;
}

const MNEMONIC = 'phrase words';

beforeEach(() => {
  mockCalls.length = 0;
  useRestoreNoticeStore.getState().dismiss();
});

describe('importResolvedPhrase', () => {
  it('both: A first with the label, then F with its default label; F is scanned', async () => {
    const imp = importers();
    const result = await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      label: 'Savings',
      backupVerified: true,
      resolution: resolution(),
      importers: imp,
    });
    expect(mockCalls).toEqual(['standard:Savings', 'post-quantum:']);
    expect(imp.importStandard).toHaveBeenCalledWith(
      expect.objectContaining({ mnemonic: MNEMONIC, backupVerified: true })
    );
    expect(imp.importPostQuantum).toHaveBeenCalledWith(
      expect.objectContaining({ mnemonic: MNEMONIC, backupVerified: true })
    );
    expect(result.added).toEqual([
      { kind: 'standard', address: 'A_ADDRESS' },
      { kind: 'post-quantum', address: 'F_ADDRESS' },
    ]);
    expect(mockStartScan).toHaveBeenCalledWith({
      accountId: 'f-id',
      address: 'F_ADDRESS',
      salt: 5,
      publicKey: PK,
      source: 'phrase',
    });
    const notice = useRestoreNoticeStore.getState().notice!;
    expect(notice.added).toEqual(result.added);
    expect(notice.rekeyedOffers.map((o) => o.account.address)).toEqual([
      'REKEYED_ADDRESS',
    ]);
    expect(notice.legacy?.address).toBe('LEGACY_ADDRESS');
  });

  it('standard: only A, no scan', async () => {
    const imp = importers();
    await importResolvedPhrase({
      plan: 'standard',
      mnemonic: MNEMONIC,
      label: 'Mine',
      backupVerified: false,
      resolution: resolution({ rekeyedOffers: [] }),
      importers: imp,
    });
    expect(mockCalls).toEqual(['standard:Mine']);
    expect(mockStartScan).not.toHaveBeenCalled();
  });

  it('says where each restored account has activity', async () => {
    const facts = resolution({
      standard: {
        address: 'A_ADDRESS',
        byNetwork: {
          [VOI]: { status: 'no-state' },
          [ALGO]: { status: 'state' },
        },
      },
      postQuantum: {
        address: 'F_ADDRESS',
        salt: 5,
        byNetwork: {
          [VOI]: { status: 'no-state' },
          [ALGO]: { status: 'state' },
        },
      },
    });
    const activityOf = async (
      plan: 'standard' | 'both',
      discoveryFailed = false
    ) => {
      await importResolvedPhrase({
        plan,
        mnemonic: MNEMONIC,
        backupVerified: true,
        resolution: { ...facts, discoveryFailed },
        importers: importers(),
      });
      return useRestoreNoticeStore.getState().notice!.activity;
    };
    const a = {
      account: { kind: 'standard', address: 'A_ADDRESS' },
      found: [ALGO],
      none: [VOI],
    };
    const f = {
      account: { kind: 'post-quantum', address: 'F_ADDRESS' },
      found: [ALGO],
    };
    expect(await activityOf('standard')).toEqual([a]);
    expect(await activityOf('both')).toEqual([a, { ...f, none: [VOI] }]);
    // The accounts rekeyed to F couldn't be searched: Voi isn't called empty.
    expect(await activityOf('both', true)).toEqual([a, { ...f, none: [] }]);
  });

  it('post-quantum: only F, which takes the label', async () => {
    await importResolvedPhrase({
      plan: 'post-quantum',
      mnemonic: MNEMONIC,
      label: 'Quantum',
      backupVerified: false,
      resolution: resolution(),
      importers: importers(),
    });
    expect(mockCalls).toEqual(['post-quantum:Quantum']);
  });

  it('both, with F already here: adds A and says F was already there', async () => {
    const result = await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers({
        importPostQuantum: jest.fn(async () => {
          throw new AccountExistsError('Account already exists in wallet');
        }),
      }),
    });
    expect(result.added).toEqual([{ kind: 'standard', address: 'A_ADDRESS' }]);
    expect(result.alreadyPresent).toEqual([
      { kind: 'post-quantum', address: 'F_ADDRESS' },
    ]);
    expect(mockStartScan).not.toHaveBeenCalled();
  });

  it('both, with A already here: adds F', async () => {
    const result = await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers({
        importStandard: jest.fn(async () => {
          throw new AccountExistsError('Account already exists in wallet');
        }),
      }),
    });
    expect(result.added).toEqual([
      { kind: 'post-quantum', address: 'F_ADDRESS' },
    ]);
    expect(result.alreadyPresent).toEqual([
      { kind: 'standard', address: 'A_ADDRESS' },
    ]);
  });

  it('every planned account already here: refused with the duplicate copy', async () => {
    const exists = jest.fn(async () => {
      throw new AccountExistsError('Account already exists in wallet');
    });
    await expect(
      importResolvedPhrase({
        plan: 'both',
        mnemonic: MNEMONIC,
        backupVerified: false,
        resolution: resolution(),
        importers: importers({
          importStandard: exists,
          importPostQuantum: exists,
        }),
      })
    ).rejects.toThrow('Account already exists in wallet');
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  it('F fails after A was added: a partial success, not an error', async () => {
    const result = await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers({
        importPostQuantum: jest.fn(async () => {
          throw new Error("This device can't use post-quantum accounts.");
        }),
      }),
    });
    expect(result.added).toEqual([{ kind: 'standard', address: 'A_ADDRESS' }]);
    expect(result.postQuantumFailed).toBe(
      "This device can't use post-quantum accounts."
    );
    expect(useRestoreNoticeStore.getState().notice?.postQuantumFailed).toBe(
      "This device can't use post-quantum accounts."
    );
  });

  it('a failed A import stops before F', async () => {
    const imp = importers({
      importStandard: jest.fn(async () => {
        throw new Error('storage failed');
      }),
    });
    await expect(
      importResolvedPhrase({
        plan: 'both',
        mnemonic: MNEMONIC,
        backupVerified: false,
        resolution: resolution(),
        importers: imp,
      })
    ).rejects.toThrow('storage failed');
    expect(imp.importPostQuantum).not.toHaveBeenCalled();
  });

  it('only F planned, and it fails: the error is thrown', async () => {
    await expect(
      importResolvedPhrase({
        plan: 'post-quantum',
        mnemonic: MNEMONIC,
        backupVerified: false,
        resolution: resolution(),
        importers: importers({
          importPostQuantum: jest.fn(async () => {
            throw new Error('no');
          }),
        }),
      })
    ).rejects.toThrow('no');
  });

  it('the Falcon-unavailable notice is published with the standard account', async () => {
    await importResolvedPhrase({
      plan: 'standard',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution({
        postQuantum: null,
        legacy: null,
        rekeyedOffers: [],
        postQuantumUnavailable: true,
        decision: {
          kind: 'import',
          plan: 'standard',
          why: 'post-quantum-unavailable',
        },
      }),
      importers: importers(),
    });
    expect(
      useRestoreNoticeStore.getState().notice?.postQuantumUnavailable
    ).toBe(true);
  });
});

describe('F is already in the wallet, but not as a post-quantum account', () => {
  const exists = () =>
    jest.fn(async () => {
      throw new AccountExistsError('Account already exists in wallet');
    });
  const watchAtF = () =>
    mockReadWallet.mockResolvedValueOnce({
      accounts: [{ address: 'F_ADDRESS', type: 'watch' }],
    });
  const WATCH_COPY =
    'This post-quantum address is already in the wallet as a watch account. Remove that account, then import the phrase again.';

  it('both: A is added; F is a failure with the copy, and nothing is offered', async () => {
    watchAtF();
    const result = await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers({ importPostQuantum: exists() }),
    });
    expect(result.added).toEqual([{ kind: 'standard', address: 'A_ADDRESS' }]);
    expect(result.alreadyPresent).toEqual([]);
    expect(result.postQuantumFailed).toBe(WATCH_COPY);
    const notice = useRestoreNoticeStore.getState().notice!;
    expect(notice.alreadyPresent).toEqual([]);
    expect(notice.postQuantumFailed).toBe(WATCH_COPY);
    expect(notice.rekeyedOffers).toEqual([]);
  });

  it('nothing added: the copy is the error, not the duplicate copy', async () => {
    watchAtF();
    await expect(
      importResolvedPhrase({
        plan: 'both',
        mnemonic: MNEMONIC,
        backupVerified: false,
        resolution: resolution(),
        importers: importers({
          importStandard: exists(),
          importPostQuantum: exists(),
        }),
      })
    ).rejects.toThrow(WATCH_COPY);
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
  });

  it('post-quantum only: the copy names the type that is there', async () => {
    mockReadWallet.mockResolvedValueOnce({
      accounts: [{ address: 'F_ADDRESS', type: 'ledger' }],
    });
    await expect(
      importResolvedPhrase({
        plan: 'post-quantum',
        mnemonic: MNEMONIC,
        backupVerified: false,
        resolution: resolution(),
        importers: importers({ importPostQuantum: exists() }),
      })
    ).rejects.toThrow(
      'This post-quantum address is already in the wallet as a Ledger account. Remove that account, then import the phrase again.'
    );
  });

  it('a post-quantum record at F is "already present", with the offers, as before', async () => {
    const result = await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers({ importPostQuantum: exists() }),
    });
    expect(result.alreadyPresent).toEqual([
      { kind: 'post-quantum', address: 'F_ADDRESS' },
    ]);
    expect(result.postQuantumFailed).toBeUndefined();
    expect(
      useRestoreNoticeStore
        .getState()
        .notice!.rekeyedOffers.map((o) => o.account.address)
    ).toEqual(['REKEYED_ADDRESS']);
  });

  const READ_FAILED_COPY =
    "Couldn't read this wallet to check the post-quantum address. Try importing the phrase again.";

  it('a failed wallet read: A is added; F fails saying the check could not finish, and nothing is offered', async () => {
    mockReadWallet.mockRejectedValueOnce(new Error('storage unavailable'));
    const result = await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers({ importPostQuantum: exists() }),
    });
    expect(result.added).toEqual([{ kind: 'standard', address: 'A_ADDRESS' }]);
    expect(result.alreadyPresent).toEqual([]);
    expect(result.postQuantumFailed).toBe(READ_FAILED_COPY);
    const notice = useRestoreNoticeStore.getState().notice!;
    expect(notice.postQuantumFailed).toBe(READ_FAILED_COPY);
    expect(notice.alreadyPresent).toEqual([]);
    expect(notice.rekeyedOffers).toEqual([]);
  });

  it('a failed wallet read with nothing added: that copy is the error, not the duplicate copy', async () => {
    mockReadWallet.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(
      importResolvedPhrase({
        plan: 'post-quantum',
        mnemonic: MNEMONIC,
        backupVerified: false,
        resolution: resolution(),
        importers: importers({ importPostQuantum: exists() }),
      })
    ).rejects.toThrow(READ_FAILED_COPY);
  });
});

describe('the standard account is already here as a rekeyed one', () => {
  const exists = () =>
    jest.fn(async () => {
      throw new AccountExistsError('Account already exists in wallet');
    });
  const refused = () =>
    jest.fn(async () => {
      throw new RekeyedKeyRepairError('slot in use', 'refused');
    });
  const run = (plan: 'standard' | 'both', imp: PhraseImporters) =>
    importResolvedPhrase({
      plan,
      mnemonic: MNEMONIC,
      backupVerified: true,
      resolution: resolution(),
      importers: imp,
    });
  const A = { kind: 'standard', address: 'A_ADDRESS' };
  const F = { kind: 'post-quantum', address: 'F_ADDRESS' };
  const notice = () => useRestoreNoticeStore.getState().notice;

  it('an importer with no repair: the account is reported as already present', async () => {
    const { repairRekeyed: _none, ...imp } = importers({
      importStandard: exists(),
    });
    await expect(run('both', imp)).resolves.toMatchObject({
      added: [F],
      alreadyPresent: [A],
      keyRestored: [],
    });
    expect(notice()?.standardKeyFailed).toBeUndefined();
  });

  it('standard: a key put back is a key restored, not an account already present', async () => {
    const repairRekeyed = jest.fn(async () => ({ address: 'A_ADDRESS' }));
    const result = await run(
      'standard',
      importers({ importStandard: exists(), repairRekeyed })
    );
    expect(repairRekeyed).toHaveBeenCalledWith({
      mnemonic: MNEMONIC,
      backupVerified: true,
    });
    expect(result).toMatchObject({
      added: [],
      alreadyPresent: [],
      keyRestored: [A],
    });
    expect(result.standardKeyFailed).toBeUndefined();
    expect(notice()?.keyRestored).toEqual([A]);
  });

  it('the repair is asked for only when the standard import finds a duplicate', async () => {
    const imp = importers();
    await run('both', imp);
    expect(imp.repairRekeyed).not.toHaveBeenCalled();
  });

  it('standard, refused: the refusal is thrown', async () => {
    await expect(
      run(
        'standard',
        importers({ importStandard: exists(), repairRekeyed: refused() })
      )
    ).rejects.toMatchObject({ message: 'slot in use', outcome: 'refused' });
    expect(notice()).toBeNull();
  });

  it('both, refused: the post-quantum account is added, and the reason is on the result and the notice', async () => {
    const result = await run(
      'both',
      importers({ importStandard: exists(), repairRekeyed: refused() })
    );
    expect(result.added).toEqual([F]);
    expect(result.alreadyPresent).toEqual([]);
    expect(result.keyRestored).toEqual([]);
    expect(result.standardKeyFailed).toBe('slot in use');
    expect(notice()?.standardKeyFailed).toBe('slot in use');
    expect(notice()?.alreadyPresent).toEqual([]);
  });

  it('both, refused, and nothing else added: the refusal is thrown', async () => {
    await expect(
      run(
        'both',
        importers({
          importStandard: exists(),
          repairRekeyed: refused(),
          importPostQuantum: exists(),
        })
      )
    ).rejects.toMatchObject({ message: 'slot in use', outcome: 'refused' });
    expect(notice()).toBeNull();
  });

  it.each([
    [
      'an unconfirmed write',
      new RekeyedKeyRepairError('not confirmed', 'unconfirmed'),
    ],
    ['any other error', new Error('a reset ran')],
  ])(
    'both, %s: thrown, and the post-quantum import does not run',
    async (_name, error) => {
      const imp = importers({
        importStandard: exists(),
        repairRekeyed: jest.fn(async () => {
          throw error;
        }),
      });
      await expect(run('both', imp)).rejects.toBe(error);
      expect(imp.importPostQuantum).not.toHaveBeenCalled();
      expect(notice()).toBeNull();
    }
  );

  it('both, the key put back and the post-quantum import failed: a partial success', async () => {
    const result = await run(
      'both',
      importers({
        importStandard: exists(),
        repairRekeyed: jest.fn(async () => ({ address: 'A_ADDRESS' })),
        importPostQuantum: jest.fn(async () => {
          throw new Error('no support');
        }),
      })
    );
    expect(result).toMatchObject({
      added: [],
      keyRestored: [A],
      postQuantumFailed: 'no support',
    });
    expect(notice()?.postQuantumFailed).toBe('no support');
  });

  it('a wipe during the import still returns the reason', async () => {
    const result = await run(
      'both',
      importers({
        importStandard: exists(),
        repairRekeyed: refused(),
        importPostQuantum: jest.fn(async () => {
          runWipeResets();
          return {
            account: { id: 'f-id', address: 'F_ADDRESS', salt: 5 } as never,
            publicKey: PK,
          };
        }),
      })
    );
    expect(notice()).toBeNull();
    expect(result.standardKeyFailed).toBe('slot in use');
  });
});

describe('the notice it publishes', () => {
  it('replacing a notice cancels the scans running for it, before the new scan starts', async () => {
    useRestoreNoticeStore.getState().publish({
      source: 'file',
      added: [],
      alreadyPresent: [],
      postQuantumUnavailable: false,
      rekeyedOffers: [],
      legacy: null,
      scans: [
        {
          accountId: 'old',
          address: 'OLD',
          state: 'running',
          hits: [],
          addedHits: [],
        },
      ],
    });
    const order: string[] = [];
    mockCancelScans.mockImplementationOnce(() => order.push('cancel'));
    mockStartScan.mockImplementationOnce(async () => {
      order.push('start');
      return null;
    });
    await importResolvedPhrase({
      plan: 'post-quantum',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers(),
    });
    expect(order).toEqual(['cancel', 'start']);
    expect(useRestoreNoticeStore.getState().notice?.source).toBe('phrase');
  });

  it('with no notice showing, running scans (a background re-run) are still cancelled, before the new scan starts', async () => {
    const order: string[] = [];
    mockCancelScans.mockImplementationOnce(() => order.push('cancel'));
    mockStartScan.mockImplementationOnce(async () => {
      order.push('start');
      return null;
    });
    await importResolvedPhrase({
      plan: 'post-quantum',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers(),
    });
    expect(order).toEqual(['cancel', 'start']);
  });

  it('with no notice showing, a restore that starts no scan leaves a background re-run running', async () => {
    mockCancelScans.mockClear();
    await importResolvedPhrase({
      plan: 'standard',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution({ rekeyedOffers: [] }),
      importers: importers(),
    });
    expect(mockStartScan).not.toHaveBeenCalled();
    expect(mockCancelScans).not.toHaveBeenCalled();
  });

  it('a wipe during the import publishes no notice and starts no scan', async () => {
    await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers({
        importPostQuantum: jest.fn(async () => {
          runWipeResets();
          return {
            account: { id: 'f-id', address: 'F_ADDRESS', salt: 5 } as never,
            publicKey: PK,
          };
        }),
      }),
    });
    expect(useRestoreNoticeStore.getState().notice).toBeNull();
    expect(mockStartScan).not.toHaveBeenCalled();
  });
});

describe('offers', () => {
  it('a rekeyed account is imported through importAuthAccount, after F', async () => {
    await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers(),
    });
    await addRekeyedOffer(OFFER);
    expect(mockCalls).toEqual([
      'standard:',
      'post-quantum:',
      'importAuthAccount:REKEYED_ADDRESS',
    ]);
    expect(mockImportAuth).toHaveBeenCalledWith(
      expect.objectContaining({ authAccount: OFFER })
    );
    expect(
      useRestoreNoticeStore.getState().notice!.rekeyedOffers[0].state
    ).toBe('added');
  });

  it('no offers are published when F was not imported', async () => {
    await importResolvedPhrase({
      plan: 'standard',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers(),
    });
    expect(useRestoreNoticeStore.getState().notice!.rekeyedOffers).toEqual([]);
  });

  it('the Pera 7.1.0 account is added as a watch account only', async () => {
    await importResolvedPhrase({
      plan: 'standard',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: importers(),
    });
    await addLegacyWatch();
    expect(mockAddWatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'watch',
        address: 'LEGACY_ADDRESS',
        label: 'Pera 7.1.0 quantum account',
      })
    );
    expect(useRestoreNoticeStore.getState().notice!.legacy?.added).toBe(true);
  });
});

describe('branded addresses go to the watch helper only', () => {
  it('scan hits and the Pera 7.1.0 address reach addNonCanonicalWatchAccount, and nothing else', async () => {
    const watchHelper = jest.spyOn(
      require('../nonCanonicalWatch'),
      'addNonCanonicalWatchAccount'
    );
    const imp = importers();
    await importResolvedPhrase({
      plan: 'both',
      mnemonic: MNEMONIC,
      backupVerified: false,
      resolution: resolution(),
      importers: imp,
    });
    const hit = {
      address: 'HIT_ADDRESS' as NonCanonicalPQAddress,
      salt: 9,
      networkId: VOI,
    };
    useRestoreNoticeStore.getState().update((notice) => ({
      ...notice,
      scans: [
        {
          accountId: 'f-id',
          address: 'F_ADDRESS',
          state: 'complete',
          hits: [hit],
          addedHits: [],
        },
      ],
    }));
    await addRekeyedOffer(OFFER);
    await addLegacyWatch();
    await addScanHitWatch('f-id', hit);

    expect(watchHelper.mock.calls.map(([address]) => address)).toEqual([
      'LEGACY_ADDRESS',
      'HIT_ADDRESS',
    ]);
    expect(mockAddWatch.mock.calls.map(([req]) => req)).toEqual([
      expect.objectContaining({ type: 'watch', address: 'LEGACY_ADDRESS' }),
      expect.objectContaining({ type: 'watch', address: 'HIT_ADDRESS' }),
    ]);
    // The keyed and rekey paths never see a branded address.
    expect(mockImportAuth.mock.calls).toEqual([
      [
        {
          authAccount: OFFER,
          label: expect.any(String),
        },
      ],
    ]);
    const keyed = JSON.stringify([
      mockImportAuth.mock.calls,
      (imp.importStandard as jest.Mock).mock.calls,
      (imp.importPostQuantum as jest.Mock).mock.calls,
    ]);
    expect(keyed).not.toMatch(/LEGACY_ADDRESS|HIT_ADDRESS/);
  });
});

describe('parked resolutions', () => {
  it('are read until dropped', () => {
    const r = resolution();
    parkPhraseResolution('token', r);
    expect(peekPhraseResolution('token')).toBe(r);
    expect(peekPhraseResolution('token')).toBe(r);
    dropPhraseResolution('token');
    expect(peekPhraseResolution('token')).toBeUndefined();
    expect(peekPhraseResolution(undefined)).toBeUndefined();
  });
});
