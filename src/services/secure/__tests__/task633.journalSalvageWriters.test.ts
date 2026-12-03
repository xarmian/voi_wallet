// TASK-633: every pending-create journal writer reads the journal through one
// tolerant reader. When the stored text is corrupt, that reader carries the ids
// it can recover from the raw text forward (under a token no attempt can own),
// so the next write repairs the journal without dropping an interrupted
// creation's id. Real AccountSecureStorage; only platform storage is mocked.

const mockSecureValues = new Map<string, string>();
const mockPlainValues = new Map<string, string>();
let mockSecureSetFailureKey: string | undefined;

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  return {
    crypto: {
      getRandomBytes: async (n: number) =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string) =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: jest.fn(
        async (key: string) => mockSecureValues.get(key) ?? null
      ),
      setItem: jest.fn(async (key: string, value: string) => {
        if (mockSecureSetFailureKey === key) throw new Error('set failed');
        mockSecureValues.set(key, value);
      }),
      deleteItem: jest.fn(async (key: string) => {
        mockSecureValues.delete(key);
      }),
    },
    storage: {
      getItem: jest.fn(async (key: string) => mockPlainValues.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        mockPlainValues.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        mockPlainValues.delete(key);
      }),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach((key) => mockPlainValues.delete(key));
      }),
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'task633-device' },
  };
});

import algosdk from 'algosdk';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { DuplicatePendingCreateError } from '@/types/wallet';

const JOURNAL_KEY = 'voi_pending_account_creates';
const SECRET = (id: string) => `voi_account_secret_${id}`;
// A complete first key, then a torn tail whose key is complete.
const TORN = '{"acctA":"t7","acctX":"t';
const WARN = '[pending-creates] journal unreadable; salvaging ids for rewrite';

function makeAccount(id: string) {
  const kp = algosdk.generateAccount();
  const address = kp.addr.toString();
  const publicKey = Buffer.from(
    algosdk.decodeAddress(address).publicKey
  ).toString('hex');
  const now = new Date().toISOString();
  const meta = {
    id,
    address,
    publicKey,
    type: 'standard',
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: now,
    importedAt: now,
    lastUsed: now,
    mnemonic: '',
    hasBackup: false,
    backupVerified: false,
  };
  return { meta: meta as never, sk: kp.sk };
}

const create = (id: string) => {
  const a = makeAccount(id);
  return AccountSecureStorage.storeAccountForCreation(
    a.meta,
    a.sk,
    AccountSecureStorage.getResetGeneration()
  );
};

const journalText = () => mockPlainValues.get(JOURNAL_KEY);

beforeEach(() => {
  mockSecureValues.clear();
  mockPlainValues.clear();
  mockSecureSetFailureKey = undefined;
  jest.restoreAllMocks();
  (
    AccountSecureStorage as unknown as Record<string, unknown>
  ).unknownJournalDesired = undefined;
  (
    global as typeof globalThis & { __voiProcessSessionId?: string }
  ).__voiProcessSessionId = 'test-process-id';
});

describe('TASK-633 journal writers keep ids salvaged from a corrupt journal', () => {
  it('a create after a torn journal writes a parseable journal holding the salvaged ids', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockPlainValues.set(JOURNAL_KEY, TORN);
    const tokenB = await create('acctB');
    expect(tokenB).toMatch(/^t\d+$/);
    await expect(
      AccountSecureStorage.readPendingCreatesStrict()
    ).resolves.toEqual({ acctA: 'salvaged', acctX: 'salvaged', acctB: tokenB });
  });

  it('a commit keeps the salvaged entries', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockPlainValues.set(JOURNAL_KEY, TORN);
    const tokenB = await create('acctB');
    await expect(
      AccountSecureStorage.commitPendingCreate('acctB', tokenB, {
        upgrade: false,
      })
    ).resolves.toBe(true);
    await expect(
      AccountSecureStorage.readPendingCreatesStrict()
    ).resolves.toEqual({ acctA: 'salvaged', acctX: 'salvaged' });
  });

  it('a failed create rolls back without dropping the salvaged entries', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockPlainValues.set(JOURNAL_KEY, TORN);
    mockSecureSetFailureKey = SECRET('acctB');
    await expect(create('acctB')).rejects.toThrow();
    await expect(
      AccountSecureStorage.readPendingCreatesStrict()
    ).resolves.toEqual({ acctA: 'salvaged', acctX: 'salvaged' });
  });

  it('an ownership rollback deletes only its own account and keeps the salvaged entries', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockSecureValues.set(SECRET('acctA'), 'interrupted-secret-a');
    mockPlainValues.set(JOURNAL_KEY, TORN);
    const tokenB = await create('acctB');
    expect(mockSecureValues.has(SECRET('acctB'))).toBe(true);
    await AccountSecureStorage.deleteAccountIfAttemptMatches('acctB', tokenB);
    expect(mockSecureValues.has(SECRET('acctB'))).toBe(false);
    expect(mockSecureValues.get(SECRET('acctA'))).toBe('interrupted-secret-a');
    await expect(
      AccountSecureStorage.readPendingCreatesStrict()
    ).resolves.toEqual({ acctA: 'salvaged', acctX: 'salvaged' });
  });

  it('never trusts a token read from a torn journal, and never mints the salvaged token', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockSecureValues.set(SECRET('acctA'), 'interrupted-secret-a');
    mockPlainValues.set(JOURNAL_KEY, TORN);
    await AccountSecureStorage.deleteAccountIfAttemptMatches('acctA', 't7');
    await expect(
      AccountSecureStorage.commitPendingCreate('acctA', 't7', {
        upgrade: false,
      })
    ).resolves.toBe(false);
    expect(mockSecureValues.get(SECRET('acctA'))).toBe('interrupted-secret-a');
    expect(journalText()).toBe(TORN);
    const tokenB = await create('acctB');
    expect(tokenB).not.toBe('salvaged');
  });

  it('dropPendingCreateEntries leaves a torn journal alone for an absent id and repairs it when it drops one', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockPlainValues.set(JOURNAL_KEY, TORN);
    await AccountSecureStorage.dropPendingCreateEntries(['other']);
    expect(journalText()).toBe(TORN);
    await AccountSecureStorage.dropPendingCreateEntries(['acctA']);
    await expect(
      AccountSecureStorage.readPendingCreatesStrict()
    ).resolves.toEqual({ acctX: 'salvaged' });
    await AccountSecureStorage.dropPendingCreateEntries(['acctX']);
    expect(mockPlainValues.has(JOURNAL_KEY)).toBe(false);
  });

  it('a parseable journal is rewritten exactly as before, with no salvage warning', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockPlainValues.set(JOURNAL_KEY, JSON.stringify({ acctA: 't7' }));
    const tokenB = await create('acctB');
    expect(journalText()).toBe(`{"acctA":"t7","acctB":"${tokenB}"}`);
    expect(
      warn.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes('[pending-creates]'))
      )
    ).toBe(false);
  });

  it('a create whose id was salvaged is refused, and writes the recovered journal back so it parses', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockPlainValues.set(JOURNAL_KEY, TORN);
    await expect(create('acctA')).rejects.toBeInstanceOf(
      DuplicatePendingCreateError
    );
    expect(mockSecureValues.has(SECRET('acctA'))).toBe(false);
    await expect(
      AccountSecureStorage.readPendingCreatesStrict()
    ).resolves.toEqual({ acctA: 'salvaged', acctX: 'salvaged' });
  });

  it('a create whose id is in an intact journal is refused with the journal untouched', async () => {
    const intact = JSON.stringify({ acctA: 't7' });
    mockPlainValues.set(JOURNAL_KEY, intact);
    await expect(create('acctA')).rejects.toBeInstanceOf(
      DuplicatePendingCreateError
    );
    expect(journalText()).toBe(intact);
  });

  it('an array journal takes the corrupt branch and is rewritten as an object holding the new entry', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockPlainValues.set(JOURNAL_KEY, '["acctA"]');
    const tokenB = await create('acctB');
    await expect(
      AccountSecureStorage.readPendingCreatesStrict()
    ).resolves.toEqual({ acctB: tokenB });
  });

  it('warns once per corrupt read and never logs an id, a token or the raw text', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(
      (method) => jest.spyOn(console, method).mockImplementation(() => {})
    );
    const warn = spies[2];
    mockPlainValues.set(JOURNAL_KEY, TORN);
    await AccountSecureStorage.dropPendingCreateEntries(['other']);
    await AccountSecureStorage.dropPendingCreateEntries(['other']);
    const salvageWarns = () =>
      warn.mock.calls.filter((args) => args[0] === WARN);
    expect(salvageWarns()).toHaveLength(2);
    expect(salvageWarns().every((args) => args.length === 1)).toBe(true);
    // The create reads the torn journal once and writes a parseable one; the
    // commit then reads that and warns no more.
    const tokenB = await create('acctB');
    await AccountSecureStorage.commitPendingCreate('acctB', tokenB, {
      upgrade: false,
    });
    expect(salvageWarns()).toHaveLength(3);
    for (const spy of spies)
      for (const args of spy.mock.calls)
        for (const arg of args) {
          const text = typeof arg === 'string' ? arg : JSON.stringify(arg);
          expect(text ?? '').not.toContain('acctA');
          expect(text ?? '').not.toContain('acctX');
          expect(text ?? '').not.toContain('t7');
          expect(text ?? '').not.toContain(TORN);
        }
  });
});
