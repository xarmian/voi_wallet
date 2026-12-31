// One account saved twice: two wallet entries with the same address, each with
// its own copy of the key. A delete that says the other copy stays, and a
// conversion that must leave no copy, check that inside the key mutex and
// delete nothing when it does not hold. Keys are encrypted and read for real.

jest.mock('@/platform', () =>
  require('./fixtures/task478Platform').createTask478Platform()
);
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {}),
    multiRemove: jest.fn(async () => {}),
    multiSet: jest.fn(async () => {}),
    getAllKeys: jest.fn(async () => []),
  },
}));
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));
// The device-key KDF on node's native crypto: same bytes, less CPU time.
jest.mock('react-native-quick-crypto', () => {
  const nodeCrypto = require('crypto');
  return { pbkdf2: nodeCrypto.pbkdf2, scrypt: nodeCrypto.scrypt };
});

import { secureStorage } from '@/platform';
import {
  AccountCopyExistsError,
  AccountDeletionPreconditionError,
  AccountType,
} from '@/types/wallet';
import { keyBelongsToAddress } from '@/utils/keyIdentity';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';
import { UNKNOWN_WRITES_STORAGE_KEY } from '../boundedWrites';
import {
  CANARY_ADDRESS as ADDRESS,
  CANARY_MNEMONIC,
  PIN,
  REGISTRY_KEY,
  SECRET,
  mockPlatform,
  resetAll,
  slotState,
  writeUnboundKey,
} from './fixtures/task478Helpers';

let accounts: { id: string; address: string; type: AccountType }[];
let readWalletAccounts: () => Promise<typeof accounts>;

beforeEach(async () => {
  jest.restoreAllMocks();
  resetAll();
  await writeUnboundKey('removed', CANARY_MNEMONIC);
  await writeUnboundKey('other', CANARY_MNEMONIC);
  accounts = [
    { id: 'removed', address: ADDRESS, type: AccountType.STANDARD },
    { id: 'other', address: ADDRESS, type: AccountType.STANDARD },
  ];
  readWalletAccounts = async () => accounts;
});

/** Runs `onRead` in the middle of the read of the other entry's slot. */
function whileReadingOther(onRead: () => void) {
  const read = secureStorage.getItem.bind(secureStorage);
  jest.spyOn(secureStorage, 'getItem').mockImplementation(async (key) => {
    if (key === SECRET('other')) onRead();
    return read(key);
  });
}

/** An earlier delete of the other copy's key timed out and may still land. */
function leaveOtherDeleteUnresolved() {
  const key = SECRET('other');
  mockPlatform.__kv.set(
    UNKNOWN_WRITES_STORAGE_KEY,
    JSON.stringify({
      [key]: {
        key,
        op: 'delete',
        verifier: 'presence',
        attempt: 'earlier',
        sessionId: 'session',
        at: 1,
      },
    })
  );
}

/** The delete is refused with `error`, and storage was not touched at all. */
async function expectRefused(remove: () => Promise<void>, error: unknown) {
  const secure = new Map(mockPlatform.__secure);
  const kv = new Map(mockPlatform.__kv);
  mockPlatform.__state.writes.length = 0;
  await expect(remove()).rejects.toEqual(error);
  expect(mockPlatform.__state.writes).toEqual([]);
  expect(mockPlatform.__secure).toEqual(secure);
  expect(mockPlatform.__kv).toEqual(kv);
}

describe('deleteAccount keepCopy', () => {
  const remove = () =>
    AccountSecureStorage.deleteAccount('removed', {
      requireNoSecret: false,
      walletAccount: true,
      keepCopy: { id: 'other', address: ADDRESS, readWalletAccounts },
    });

  it('removes this copy, and the other one still reads its key back', async () => {
    await remove();
    expect(mockPlatform.__secure.has(SECRET('removed'))).toBe(false);
    AccountSecureStorage.clearPrivateKeyCache();
    const key = await AccountSecureStorage.getPrivateKey('other');
    expect(keyBelongsToAddress(key, ADDRESS)).toBe(true);
  });

  it.each<[string, () => Promise<void> | void]>([
    [
      'the other slot is empty',
      async () => {
        mockPlatform.__secure.delete(SECRET('other'));
        expect(await slotState('other', ADDRESS)).toBe('empty');
      },
    ],
    [
      'the other slot holds another key',
      async () => {
        await writeUnboundKey('stranger');
        mockPlatform.__secure.set(
          SECRET('other'),
          mockPlatform.__secure.get(SECRET('stranger'))!
        );
        expect(await slotState('other', ADDRESS)).toBe('key-other');
      },
    ],
    [
      'the other copy is quarantined',
      () => void mockPlatform.__kv.set(REGISTRY_KEY, '["other"]'),
    ],
    [
      'the other entry is gone from the wallet',
      () => void (accounts = accounts.slice(0, 1)),
    ],
    [
      'the other entry is a watch account',
      () => void (accounts[1].type = AccountType.WATCH),
    ],
    [
      'the wallet read fails',
      () =>
        void (readWalletAccounts = async () => {
          throw new Error('wallet unreadable');
        }),
    ],
    [
      'an earlier delete of the other key may still land',
      leaveOtherDeleteUnresolved,
    ],
    [
      'the vault changes during the read',
      () => whileReadingOther(() => SessionKeyVault.set(PIN, 'pin')),
    ],
  ])('refuses and deletes nothing when %s', async (_case, arrange) => {
    await arrange();
    await expectRefused(
      remove,
      new AccountDeletionPreconditionError(
        "The other copy of this account couldn't be checked, so nothing was deleted. Please start again."
      )
    );
  });
});

describe('deleteAccount noOtherCopy', () => {
  const remove = () =>
    AccountSecureStorage.deleteAccount('removed', {
      walletAccount: true,
      noOtherCopy: { address: ADDRESS, readWalletAccounts },
    });

  it.each([AccountType.STANDARD, AccountType.WATCH])(
    'refuses and deletes nothing when another %s entry has a key',
    async (type) => {
      accounts[1].type = type;
      await expectRefused(remove, new AccountCopyExistsError());
    }
  );

  it('refuses and deletes nothing when another slot cannot be read', async () => {
    mockPlatform.__secure.delete(SECRET('other'));
    whileReadingOther(() => {
      throw new Error('keychain unavailable');
    });
    await expectRefused(remove, new AccountCopyExistsError());
  });

  it('a watch entry with an empty slot does not block', async () => {
    mockPlatform.__secure.delete(SECRET('other'));
    accounts[1].type = AccountType.WATCH;
    await remove();
    expect(mockPlatform.__secure.has(SECRET('removed'))).toBe(false);
  });
});
