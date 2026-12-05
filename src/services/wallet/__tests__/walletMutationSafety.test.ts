let mockStore: Record<string, string> = {};

jest.mock('@/platform', () => ({
  storage: {
    getItem: jest.fn(async (key: string) => mockStore[key] ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      mockStore[key] = value;
    }),
    removeItem: jest.fn(async (key: string) => {
      delete mockStore[key];
    }),
  },
  secureStorage: {
    getItem: jest.fn(async () => null),
    deleteItem: jest.fn(async () => {}),
  },
}));
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));
jest.mock('../../secure/AccountSecureStorage', () => ({
  AccountSecureStorage: {
    getResetGeneration: () => 0,
    storeAccountForCreation: jest.fn(async () => 'token'),
    commitPendingCreate: jest.fn(async () => {}),
    deleteAccountIfAttemptMatches: jest.fn(async () => {}),
  },
}));

import algosdk from 'algosdk';
import { storage, secureStorage } from '@/platform';
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { invalidateAccountSubscribePasses } from '@/services/notifications/subscribePass';
import {
  AccountExistsError,
  AccountType,
  InvalidMnemonicError,
  ResetRacedError,
  Wallet,
} from '@/types/wallet';
import { MultiAccountWalletService as Service } from '../index';

const WALLET_KEY = 'voi_wallet_metadata';
const readWallet = (): Wallet => JSON.parse(mockStore[WALLET_KEY]);

beforeEach(() => {
  mockStore = {};
  jest.clearAllMocks();
  // clearAllMocks keeps implementations: a test that installs a legacy copy
  // must not leak it into the next one.
  jest.mocked(secureStorage.getItem).mockReset().mockResolvedValue(null);
});

afterEach(() => jest.restoreAllMocks());

it('createStandardAccount resolves with the stored account when journal finishing fails', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .mocked(AccountSecureStorage.commitPendingCreate)
    .mockRejectedValueOnce(new Error('journal commit failed'));

  const account = await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'Created',
  });

  expect(readWallet().accounts).toEqual([
    expect.objectContaining({ id: account.id, address: account.address }),
  ]);
  expect(
    AccountSecureStorage.deleteAccountIfAttemptMatches
  ).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(
    expect.any(String),
    'journal commit failed'
  );
  expect(account.mnemonic).toBeTruthy();
  expect(JSON.stringify(warn.mock.calls).includes(account.mnemonic!)).toBe(
    false
  );
});

it('importStandardAccount resolves when journal finishing fails, then refuses the stored phrase as a duplicate', async () => {
  const mnemonic = algosdk.secretKeyToMnemonic(algosdk.generateAccount().sk);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest
    .mocked(AccountSecureStorage.commitPendingCreate)
    .mockRejectedValueOnce(new Error('journal commit failed'));
  const request = { type: AccountType.STANDARD as const, mnemonic };

  const account = await Service.importStandardAccount(request);

  expect(readWallet().accounts).toEqual([
    expect.objectContaining({ id: account.id, address: account.address }),
  ]);
  expect(
    AccountSecureStorage.deleteAccountIfAttemptMatches
  ).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(
    expect.any(String),
    'journal commit failed'
  );
  expect(JSON.stringify(warn.mock.calls).includes(mnemonic)).toBe(false);
  await expect(Service.importStandardAccount(request)).rejects.toBeInstanceOf(
    AccountExistsError
  );
});

it('preserves a new account while avatar metadata updates run concurrently (#5)', async () => {
  const first = await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'First',
  });
  const [added] = await Promise.all([
    Service.createStandardAccount({ type: AccountType.STANDARD, label: 'New' }),
    Service.updateAccountMetadata({
      ...first,
      avatarUrl: 'https://example.test/avatar',
    }),
  ]);
  expect(readWallet().accounts.map((account) => account.id)).toEqual([
    first.id,
    added.id,
  ]);
  expect(readWallet().accounts[0].avatarUrl).toBe(
    'https://example.test/avatar'
  );
});

it('preserves both simultaneous additions to an existing wallet (#5)', async () => {
  const first = await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'First',
  });
  const added = await Promise.all(
    ['Second', 'Third'].map((label) =>
      Service.createStandardAccount({ type: AccountType.STANDARD, label })
    )
  );
  expect(readWallet().accounts.map((account) => account.id)).toEqual([
    first.id,
    ...added.map((account) => account.id),
  ]);
});

it.each([
  'primary failure',
  'corrupt JSON',
  'empty blob',
  'invalid accounts',
  'null JSON',
])('refuses to replace an unreadable wallet: %s (#6)', async (failure) => {
  await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'Existing',
  });
  if (failure === 'corrupt JSON') mockStore[WALLET_KEY] = '{broken';
  if (failure === 'empty blob') mockStore[WALLET_KEY] = '';
  if (failure === 'invalid accounts') mockStore[WALLET_KEY] = '{"accounts":{}}';
  if (failure === 'null JSON') mockStore[WALLET_KEY] = 'null';
  const before = mockStore[WALLET_KEY];
  jest.mocked(storage.setItem).mockClear();
  if (failure === 'primary failure') {
    jest
      .mocked(storage.getItem)
      .mockRejectedValueOnce(new Error('read unavailable'));
  }
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await expect(
    Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'New',
    }).then(() => undefined)
  ).rejects.toThrow();
  expect(mockStore[WALLET_KEY]).toBe(before);
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('propagates legacy read failure instead of creating an empty wallet (#6)', async () => {
  jest
    .mocked(secureStorage.getItem)
    .mockRejectedValueOnce(new Error('keychain unavailable'));
  jest.spyOn(console, 'error').mockImplementation(() => {});
  await expect(
    Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'New',
    }).then(() => undefined)
  ).rejects.toThrow();
  expect(storage.setItem).not.toHaveBeenCalled();
});

it('allows fresh creation after a completed metadata wipe', async () => {
  await Service.clearAllWallets();
  const account = await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'Fresh',
  });
  expect(readWallet().accounts.map((entry) => entry.id)).toEqual([account.id]);
});

it('applies only an avatar patch, retaining newer account fields', async () => {
  const first = await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'First',
  });
  await Service.updateAccountLabel(first.id, 'Renamed');
  await Service.updateAccountMetadata({
    id: first.id,
    avatarUrl: 'https://example.test/avatar',
  });
  expect(readWallet().accounts[0]).toMatchObject({
    label: 'Renamed',
    avatarUrl: 'https://example.test/avatar',
  });
});

it.each(['label', 'active', 'read repair'])(
  'preserves a new account racing a %s write (#5)',
  async (operation) => {
    const first = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'First',
    });
    if (operation === 'read repair') {
      const wallet = readWallet();
      delete (wallet.accounts[0] as Partial<typeof first>).backupVerified;
      mockStore[WALLET_KEY] = JSON.stringify(wallet);
    }
    const [added] = await Promise.all([
      Service.createStandardAccount({
        type: AccountType.STANDARD,
        label: 'New',
      }),
      operation === 'label'
        ? Service.updateAccountLabel(first.id, 'Renamed')
        : operation === 'active'
          ? Service.setActiveAccount(first.id)
          : Service.getCurrentWallet(),
    ]);
    expect(readWallet().accounts.map((account) => account.id)).toEqual([
      first.id,
      added.id,
    ]);
  }
);

it('preserves a new account while reconciliation prunes the old account (#5)', async () => {
  const first = await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'First',
  });
  const [added, pruned] = await Promise.allSettled([
    Service.createStandardAccount({ type: AccountType.STANDARD, label: 'New' }),
    Service.pruneStandardAccounts([first.id]),
  ]);
  expect(pruned.status).toBe('fulfilled');
  if (added.status === 'fulfilled') {
    expect(readWallet().accounts.map((account) => account.id)).toEqual([
      added.value.id,
    ]);
  } else {
    // Pruning may wipe an empty wallet first; the add must explicitly abort.
    expect(added.reason).toBeInstanceOf(ResetRacedError);
    expect(mockStore[WALLET_KEY]).toBeUndefined();
  }
});

// The two abort checks are before queue/invalidation and immediately before
// the first write (after the read and no-op checks).
describe('pruneStandardAccounts abort boundaries', () => {
  it('check 1 aborts before queueing, invalidation, reads, or writes', async () => {
    const first = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'First',
    });
    const second = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Second',
    });
    const before = mockStore[WALLET_KEY];
    jest.mocked(storage.getItem).mockClear();
    jest.mocked(storage.setItem).mockClear();
    jest.mocked(invalidateAccountSubscribePasses).mockClear();
    const onCommit = jest.fn();
    const result = await Service.pruneStandardAccounts([first.id], {
      shouldAbort: () => true,
      onCommit,
    });
    expect(result).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
    expect(invalidateAccountSubscribePasses).not.toHaveBeenCalled();
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(mockStore[WALLET_KEY]).toBe(before);
    expect(readWallet().accounts.map(({ id }) => id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it('check 2 leaves a multi-account wallet byte-identical', async () => {
    const first = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'First',
    });
    await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Second',
    });
    const before = mockStore[WALLET_KEY];
    let checks = 0;
    const onCommit = jest.fn();
    jest.mocked(storage.setItem).mockClear();
    const result = await Service.pruneStandardAccounts([first.id], {
      shouldAbort: () => ++checks === 2,
      onCommit,
    });
    const readsAfterPrune = jest.mocked(storage.getItem).mock.calls.length;
    expect(result).toBe(false);
    expect(onCommit).not.toHaveBeenCalled();
    expect(readsAfterPrune).toBeGreaterThan(0);
    expect(mockStore[WALLET_KEY]).toBe(before);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('check 2 leaves an empty-wallet prune byte-identical without tombstone or cache clear', async () => {
    const only = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Only',
    });
    const before = mockStore[WALLET_KEY];
    let checks = 0;
    jest.mocked(storage.getItem).mockClear();
    jest.mocked(storage.setItem).mockClear();
    const result = await Service.pruneStandardAccounts([only.id], {
      shouldAbort: () => ++checks === 2,
    });
    const readsAfterPrune = jest.mocked(storage.getItem).mock.calls.length;
    expect(result).toBe(false);
    expect(mockStore[WALLET_KEY]).toBe(before);
    expect(readWallet().accounts.map(({ id }) => id)).toEqual([only.id]);
    expect(mockStore['voi_wallet_wipe_tombstone']).toBeUndefined();
    expect(readsAfterPrune).toBeGreaterThan(0);
  });

  it('never aborting prunes the account and returns true', async () => {
    const first = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'First',
    });
    const second = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Second',
    });
    expect(await Service.pruneStandardAccounts([first.id])).toBe(true);
    expect(readWallet().accounts.map(({ id }) => id)).toEqual([second.id]);
  });

  it('commits after reads and synchronously before the first multi-wallet write', async () => {
    const first = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'First',
    });
    await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Second',
    });
    const order: string[] = [];
    jest.mocked(storage.getItem).mockImplementation(async (key) => {
      order.push(`read:${key}`);
      return mockStore[key] ?? null;
    });
    jest.mocked(storage.setItem).mockImplementation(async (key, value) => {
      order.push(`write:${key}`);
      mockStore[key] = value;
    });
    let checks = 0;
    let ticked = false;
    const onCommit = jest.fn(() => {
      expect(ticked).toBe(false);
      order.push('commit');
    });
    const result = await Service.pruneStandardAccounts([first.id], {
      shouldAbort: () => {
        if (++checks === 2)
          void Promise.resolve().then(() => {
            ticked = true;
          });
        return false;
      },
      onCommit,
    });
    expect(result).toBe(true);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(order.indexOf('commit')).toBeGreaterThan(
      order.findLastIndex((entry) => entry.startsWith('read:'))
    );
    expect(order.indexOf('commit')).toBeLessThan(
      order.findIndex((entry) => entry.startsWith('write:'))
    );
  });

  it('calls onCommit before the empty-wallet tombstone write', async () => {
    const only = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Only',
    });
    const order: string[] = [];
    jest.mocked(storage.setItem).mockImplementation(async (key, value) => {
      order.push(`write:${key}`);
      mockStore[key] = value;
    });
    const onCommit = jest.fn(() => order.push('commit'));
    await Service.pruneStandardAccounts([only.id], { onCommit });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(order.indexOf('commit')).toBeLessThan(
      order.findIndex((entry) => entry.startsWith('write:'))
    );
  });

  it('does not commit when the wallet is missing or no requested id matches', async () => {
    const missingCommit = jest.fn();
    await expect(
      Service.pruneStandardAccounts(['missing'], { onCommit: missingCommit })
    ).resolves.toBe(false);
    expect(missingCommit).not.toHaveBeenCalled();

    await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Existing',
    });
    const noMatchCommit = jest.fn();
    await expect(
      Service.pruneStandardAccounts(['not-in-wallet'], {
        onCommit: noMatchCommit,
      })
    ).resolves.toBe(false);
    expect(noMatchCommit).not.toHaveBeenCalled();
  });

  it('does not commit when the wallet reset epoch changes during the read', async () => {
    const only = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Only',
    });
    let releaseRead!: (value: string | null) => void;
    let enteredRead!: () => void;
    const readEntered = new Promise<void>((resolve) => {
      enteredRead = resolve;
    });
    jest.mocked(storage.getItem).mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          releaseRead = resolve;
          enteredRead();
        })
    );
    const onCommit = jest.fn();
    const prune = Service.pruneStandardAccounts([only.id], { onCommit });
    await readEntered;
    const reset = Service.clearAllWallets();
    releaseRead(mockStore[WALLET_KEY]);
    await expect(prune).resolves.toBe(false);
    await reset;
    expect(onCommit).not.toHaveBeenCalled();
  });
});

// Review follow-up (TASK-440): a mutation on the write chain must not wait
// on the legacy keychain without bound, and must never mutate (and so
// sanitize away the secrets of) an unmigrated legacy wallet copy.
it('bounds the legacy keychain read a mutation makes on the write chain', async () => {
  jest.useFakeTimers();
  try {
    jest
      .mocked(secureStorage.getItem)
      .mockImplementationOnce(() => new Promise(() => {}));
    const pending = Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'First',
    });
    const outcome = pending.then(
      () => 'created',
      (error: Error) => error.message
    );
    await jest.advanceTimersByTimeAsync(5000);

    expect(await outcome).toContain(
      'Wallet storage did not respond; try again'
    );
    expect(mockStore[WALLET_KEY]).toBeUndefined();

    // The chain is free again: the next write goes through.
    await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Next',
    });
    expect(readWallet().accounts).toHaveLength(1);
  } finally {
    jest.useRealTimers();
  }
});

it('never mutates an unmigrated legacy wallet copy', async () => {
  const legacy = JSON.stringify({
    id: 'legacy',
    version: '1.0',
    createdAt: '2025-01-01T00:00:00.000Z',
    accounts: [
      {
        id: 'old',
        address: 'OLD',
        type: AccountType.STANDARD,
        mnemonic: 'only copy of the phrase',
      },
    ],
    activeAccountId: 'old',
    settings: {},
  });
  jest.mocked(secureStorage.getItem).mockResolvedValue(legacy);

  await expect(
    Service.updateAccountMetadata({ id: 'old', label: 'Renamed' } as never)
  ).rejects.toThrow('Wallet data has not been migrated yet');
  expect(mockStore[WALLET_KEY]).toBeUndefined();
  expect(storage.setItem).not.toHaveBeenCalledWith(
    WALLET_KEY,
    expect.anything()
  );
});

// Audit 10-29, Luna P2 on #240: a create/import that stored its secret but
// failed before the wallet metadata committed must not leave the secret
// behind, whatever the failure (not only a raced reset).
it('rolls back the create secret when the wallet write fails for any reason', async () => {
  const { AccountSecureStorage } = require('../../secure/AccountSecureStorage');
  // A present-but-corrupt wallet blob: the strict in-chain read throws.
  mockStore[WALLET_KEY] = '{"accounts":';

  await expect(
    Service.createStandardAccount({ type: AccountType.STANDARD, label: 'X' })
  ).rejects.toThrow();

  expect(AccountSecureStorage.storeAccountForCreation).toHaveBeenCalledTimes(1);
  expect(
    AccountSecureStorage.deleteAccountIfAttemptMatches
  ).toHaveBeenCalledTimes(1);
  expect(AccountSecureStorage.commitPendingCreate).not.toHaveBeenCalled();
});

it('rolls back the import secret when the in-chain write rejects it', async () => {
  const algosdk = require('algosdk');
  const { AccountSecureStorage } = require('../../secure/AccountSecureStorage');
  await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'First',
  });
  jest.clearAllMocks();
  const imported = algosdk.generateAccount();
  // A concurrent add of the same address lands between the duplicate
  // pre-check and the in-chain write, which rejects the duplicate.
  jest
    .mocked(AccountSecureStorage.storeAccountForCreation)
    .mockImplementationOnce(async () => {
      const wallet = readWallet();
      wallet.accounts.push({
        ...wallet.accounts[0],
        id: 'concurrent',
        address: imported.addr.toString(),
      });
      mockStore[WALLET_KEY] = JSON.stringify(wallet);
      return 'token';
    });

  await expect(
    Service.importStandardAccount({
      type: AccountType.STANDARD,
      mnemonic: algosdk.secretKeyToMnemonic(imported.sk),
      label: 'Imported',
    } as never)
  ).rejects.toThrow();

  expect(
    AccountSecureStorage.deleteAccountIfAttemptMatches
  ).toHaveBeenCalledTimes(1);
  expect(AccountSecureStorage.commitPendingCreate).not.toHaveBeenCalled();
});

it('fails an import closed, before storing a secret, when the legacy read hangs', async () => {
  jest.useFakeTimers();
  try {
    jest
      .mocked(secureStorage.getItem)
      .mockImplementationOnce(() => new Promise(() => {}));
    const {
      AccountSecureStorage,
    } = require('../../secure/AccountSecureStorage');
    const outcome = Service.importStandardAccount({
      type: AccountType.STANDARD,
      mnemonic: require('algosdk').secretKeyToMnemonic(
        require('algosdk').generateAccount().sk
      ),
      label: 'Imported',
    } as never).then(
      () => 'imported',
      (error: Error) => error.message
    );
    await jest.advanceTimersByTimeAsync(5000);

    expect(await outcome).toContain('Wallet storage did not respond');
    expect(AccountSecureStorage.storeAccountForCreation).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

// Luna confirm round on #240 (a): an import with no label derives its default
// label from the same strict, bounded read as the duplicate check, not from
// getAccountCount (getCurrentWallet -> an unbounded legacy keychain read).
it('labels an unlabelled import from the strict read, not getAccountCount', async () => {
  const algosdk = require('algosdk');
  await Service.createStandardAccount({
    type: AccountType.STANDARD,
    label: 'First',
  });
  const getAccountCount = jest.spyOn(Service as any, 'getAccountCount');

  const imported = await Service.importStandardAccount({
    type: AccountType.STANDARD,
    mnemonic: algosdk.secretKeyToMnemonic(algosdk.generateAccount().sk),
  } as never);

  expect(imported.label).toBe('Imported Account 2');
  expect(getAccountCount).not.toHaveBeenCalled();
});

// TASK-522: the import's own duplicate check, run by itself before a wallet
// with no PIN sets one, so a phrase already in the wallet sets no PIN.
describe('assertMnemonicNotInWalletStrict (TASK-522)', () => {
  const algosdk = require('algosdk');
  const phrase = () =>
    algosdk.secretKeyToMnemonic(algosdk.generateAccount().sk);
  const addressOf = (mnemonic: string) =>
    algosdk.mnemonicToSecretKey(mnemonic).addr.toString();

  it('refuses a phrase whose address is a watch account, as the import does', async () => {
    const {
      AccountSecureStorage,
    } = require('../../secure/AccountSecureStorage');
    const mnemonic = phrase();
    await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: addressOf(mnemonic),
      label: 'Watched',
    });
    const before = mockStore[WALLET_KEY];

    const check = Service.assertMnemonicNotInWalletStrict(
      ` ${mnemonic.toUpperCase()} `
    );
    await expect(check).rejects.toBeInstanceOf(AccountExistsError);
    await expect(check).rejects.toThrow('Account already exists in wallet');
    await expect(
      Service.importStandardAccount({
        type: AccountType.STANDARD,
        mnemonic,
      } as never)
    ).rejects.toThrow('Account already exists in wallet');
    expect(mockStore[WALLET_KEY]).toBe(before);
    expect(AccountSecureStorage.storeAccountForCreation).not.toHaveBeenCalled();
  });

  it('accepts a phrase the wallet does not hold, and on a device with no wallet', async () => {
    await expect(
      Service.assertMnemonicNotInWalletStrict(phrase())
    ).resolves.toBeUndefined();
    await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: addressOf(phrase()),
      label: 'Other',
    });
    await expect(
      Service.assertMnemonicNotInWalletStrict(phrase())
    ).resolves.toBeUndefined();
  });

  it('fails closed on a wallet read failure', async () => {
    await Service.addWatchAccount({
      type: AccountType.WATCH,
      address: addressOf(phrase()),
      label: 'Watched',
    });
    jest
      .mocked(storage.getItem)
      .mockRejectedValueOnce(new Error('read unavailable'));
    await expect(
      Service.assertMnemonicNotInWalletStrict(phrase())
    ).rejects.toThrow();
  });

  it('refuses an invalid phrase as the import does', async () => {
    await expect(
      Service.assertMnemonicNotInWalletStrict('not a phrase')
    ).rejects.toBeInstanceOf(InvalidMnemonicError);
  });
});

// Luna confirm round on #240 (b): once the wallet blob is written the add has
// committed. A failure clearing the wipe tombstone afterwards must not fail
// the create (whose catch would delete the secret of a persisted account).
it('keeps the secret of an account whose metadata landed when the tombstone clear fails', async () => {
  const { AccountSecureStorage } = require('../../secure/AccountSecureStorage');
  const removeItem = jest.mocked(storage.removeItem);
  const original = removeItem.getMockImplementation();
  removeItem.mockImplementation(async (key: string) => {
    if (key === 'voi_wallet_wiped') throw new Error('disk busy');
    delete mockStore[key];
  });
  try {
    const created = await Service.createStandardAccount({
      type: AccountType.STANDARD,
      label: 'Landed',
    });

    expect(readWallet().accounts.map((account) => account.id)).toEqual([
      created.id,
    ]);
    expect(
      AccountSecureStorage.deleteAccountIfAttemptMatches
    ).not.toHaveBeenCalled();
    expect(AccountSecureStorage.commitPendingCreate).toHaveBeenCalledTimes(1);
  } finally {
    removeItem.mockImplementation(original!);
  }
});

// TASK-443: getCurrentWallet's legacy migration read is bounded too, so every
// caller that reaches it (default labels, the watch/remote-signer/rekeyed
// duplicate checks) settles instead of hanging on a stuck keychain, and the
// write that follows still fails closed in the chain.
describe('getCurrentWallet legacy read is bounded (TASK-443)', () => {
  const algosdk = require('algosdk');
  const address = () => algosdk.generateAccount().addr.toString();
  // Each path crosses its bounded reads in sequence: createStandardAccount two
  // (getAccountCount, then the write chain), the other imports three (the
  // duplicate/auth lookup, the default-label count, then the write chain).
  const TWO_DEADLINES_MS = 10_000;
  const THREE_DEADLINES_MS = 15_000;

  const settle = (pending: Promise<unknown>) =>
    pending.then(
      () => 'resolved',
      (error: Error) => `rejected: ${error.message}`
    );

  beforeEach(() => {
    jest.useFakeTimers();
    jest
      .mocked(secureStorage.getItem)
      .mockImplementation(() => new Promise(() => {}));
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('getCurrentWallet reads as null at the deadline and migrates nothing', async () => {
    const outcome = Service.getCurrentWallet();
    await jest.advanceTimersByTimeAsync(5000);
    expect(await outcome).toBeNull();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  // AccountSecureStorage is mocked in this file, so this covers the wallet
  // service's reads only; the secret store's own keychain reads (e.g. its PIN
  // check) are a separate, still-unbounded seam flagged on TASK-443.
  it('createStandardAccount (default label via getAccountCount) settles and fails closed', async () => {
    const outcome = settle(
      Service.createStandardAccount({ type: AccountType.STANDARD })
    );
    await jest.advanceTimersByTimeAsync(TWO_DEADLINES_MS);
    expect(await outcome).toContain('Wallet storage did not respond');
    expect(mockStore[WALLET_KEY]).toBeUndefined();
  });

  it('addWatchAccount (duplicate check) settles and fails closed', async () => {
    const outcome = settle(
      Service.addWatchAccount({ type: AccountType.WATCH, address: address() })
    );
    await jest.advanceTimersByTimeAsync(THREE_DEADLINES_MS);
    expect(await outcome).toContain('Wallet storage did not respond');
    expect(mockStore[WALLET_KEY]).toBeUndefined();
  });

  it('addRemoteSignerAccount (duplicate check) settles and fails closed', async () => {
    const account = algosdk.generateAccount();
    const outcome = settle(
      Service.addRemoteSignerAccount({
        type: AccountType.REMOTE_SIGNER,
        address: account.addr.toString(),
        publicKey: Buffer.from(account.sk.slice(32)).toString('hex'),
        signerDeviceId: 'device-1',
      } as never)
    );
    await jest.advanceTimersByTimeAsync(THREE_DEADLINES_MS);
    expect(await outcome).toContain('Wallet storage did not respond');
    expect(mockStore[WALLET_KEY]).toBeUndefined();
  });

  it('detectRekeyedAccount (auth-address lookup) settles and fails closed', async () => {
    jest
      .spyOn(Service as any, 'verifyRekeyRelationship')
      .mockResolvedValue(true);
    const outcome = settle(
      Service.detectRekeyedAccount({
        type: AccountType.REKEYED,
        originalAddress: address(),
        authAddress: address(),
      })
    );
    await jest.advanceTimersByTimeAsync(THREE_DEADLINES_MS);
    expect(await outcome).toContain('Wallet storage did not respond');
    expect(mockStore[WALLET_KEY]).toBeUndefined();
  });

  // Codex bug-hunter on 738e81d: getCurrentWallet's null is ambiguous, so a
  // decision that must not fail open confirms it with the strict read.
  it('getCurrentWalletConfirmed throws when the legacy read times out', async () => {
    const outcome = settle(Service.getCurrentWalletConfirmed());
    await jest.advanceTimersByTimeAsync(TWO_DEADLINES_MS);
    expect(await outcome).toContain('Wallet storage did not respond');
  });

  it('getCurrentWalletConfirmed reads a genuinely absent wallet as null', async () => {
    jest.mocked(secureStorage.getItem).mockResolvedValue(null);
    expect(await Service.getCurrentWalletConfirmed()).toBeNull();
  });

  it('detectRekeyedAccount never persists canSign: false from a lookup that timed out', async () => {
    // The auth lookup's legacy read stalls; every later read finds a legacy
    // wallet holding the STANDARD auth account. Before the confirmed read, the
    // default-label read migrated it and the import persisted canSign: false.
    const authAddress = address();
    const legacy = JSON.stringify({
      id: 'w',
      version: '1.0',
      createdAt: new Date(0).toISOString(),
      activeAccountId: 'auth',
      accounts: [
        {
          id: 'auth',
          address: authAddress,
          publicKey: '00',
          type: AccountType.STANDARD,
          label: 'Auth',
          mnemonic: '',
          createdAt: new Date(0).toISOString(),
        },
      ],
    });
    jest
      .mocked(secureStorage.getItem)
      .mockReset()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue(legacy);
    jest
      .spyOn(Service as any, 'verifyRekeyRelationship')
      .mockResolvedValue(true);

    const outcome = settle(
      Service.detectRekeyedAccount({
        type: AccountType.REKEYED,
        originalAddress: address(),
        authAddress,
      })
    );
    await jest.advanceTimersByTimeAsync(THREE_DEADLINES_MS);

    expect(await outcome).toMatch(/^rejected: /);
    const persisted = mockStore[WALLET_KEY]
      ? (JSON.parse(mockStore[WALLET_KEY]) as Wallet).accounts
      : [];
    expect(persisted.some((acc) => acc.type === AccountType.REKEYED)).toBe(
      false
    );
  });
});
