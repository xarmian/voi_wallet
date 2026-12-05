// Before Receive shows a post-quantum address, the stored key is read back
// (through the vault gate, no key cache) and re-derived. Only a key that
// derives the record's own address passes, and a pass is remembered for the
// session only; a lock or a wipe forgets it.
//
// SECURITY NOTE: throwaway keys only; storage is an in-memory Map.

const mockSecure = new Map<string, string>();
const mockKv = new Map<string, string>();

jest.mock('@/platform', () => {
  const nodeCrypto = require('crypto');
  return {
    crypto: {
      getRandomBytes: async (n: number): Promise<Uint8Array> =>
        Uint8Array.from(nodeCrypto.randomBytes(n)),
      sha256: async (input: string): Promise<string> =>
        nodeCrypto.createHash('sha256').update(input).digest('hex'),
      randomUUID: () => nodeCrypto.randomUUID(),
    },
    secureStorage: {
      getItem: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
      deleteItem: jest.fn(async (k: string) => {
        mockSecure.delete(k);
      }),
      getItemWithAuth: jest.fn(async (k: string) =>
        mockSecure.has(k) ? mockSecure.get(k)! : null
      ),
      setItemWithAuth: jest.fn(async (k: string, v: string) => {
        mockSecure.set(k, v);
      }),
    },
    storage: {
      getItem: jest.fn(async (k: string) =>
        mockKv.has(k) ? mockKv.get(k)! : null
      ),
      setItem: jest.fn(async (k: string, v: string) => {
        mockKv.set(k, v);
      }),
      removeItem: jest.fn(async (k: string) => {
        mockKv.delete(k);
      }),
      multiRemove: jest.fn(async (keys: string[]) => {
        keys.forEach((k) => mockKv.delete(k));
      }),
    },
    biometrics: {
      isAvailable: async () => false,
      isEnrolled: async () => false,
    },
    deviceId: { getDeviceId: async () => 'falcon-record-check-device' },
  };
});
jest.mock('@/services/ledger/transport', () => ({
  ledgerTransportService: {},
}));
jest.mock('@/services/ledger/algorand', () => ({ ledgerAlgorandService: {} }));
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/notifications/subscribePass', () => ({
  invalidateAccountSubscribePasses: jest.fn(),
}));

import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { SessionKeyVault } from '@/services/secure/SessionKeyVault';
import { clearSessionSecurity } from '@/services/secure/sessionTeardown';
import { falconSelfTestHooks } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { AccountType } from '@/types/wallet';
import { MultiAccountWalletService as Service } from '../index';
import { verifyFalconRecord } from '../falconRecordCheck';
import { falconAddressCopyRefusal } from '../falconAddressCopy';
import { FALCON_RECORD_CHECK_COPY } from '@/services/secure/falcon/postQuantum';

const SECRET = (id: string) => `voi_account_secret_${id}`;

const internals = AccountSecureStorage as unknown as {
  scheduleV2UpgradeAfterStore(ids: string[]): void;
};

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  mockSecure.clear();
  mockKv.clear();
  clearSessionSecurity();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(AccountSecureStorage, 'hasPinStrict').mockResolvedValue(true);
  jest
    .spyOn(internals, 'scheduleV2UpgradeAfterStore')
    .mockImplementation(() => {});
  SessionKeyVault.set('123456', 'pin');
});

afterEach(() => {
  jest.restoreAllMocks();
  falconSelfTestHooks.record(true);
  SessionKeyVault.clear();
});

describe('verifyFalconRecord', () => {
  it('passes a record whose key derives its address, once per session', async () => {
    const { account } = await Service.importFalconAccountFromMnemonic(
      await Service.prepareFalconAccount()
    );
    const inspect = jest.spyOn(AccountSecureStorage, 'inspectSecretSlot');

    await expect(verifyFalconRecord(account.id)).resolves.toBe('ok');
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(inspect).toHaveBeenCalledWith(account.id, account.address, 'falcon');

    // Remembered: the second check reads no slot.
    await expect(verifyFalconRecord(account.id)).resolves.toBe('ok');
    expect(inspect).toHaveBeenCalledTimes(1);

    // A lock forgets it.
    clearSessionSecurity();
    SessionKeyVault.set('123456', 'pin');
    await expect(verifyFalconRecord(account.id)).resolves.toBe('ok');
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it('a check that spans a lock is not a pass and is not remembered', async () => {
    const { account } = await Service.importFalconAccountFromMnemonic(
      await Service.prepareFalconAccount()
    );
    const realInspect =
      AccountSecureStorage.inspectSecretSlot.bind(AccountSecureStorage);
    const inspect = jest
      .spyOn(AccountSecureStorage, 'inspectSecretSlot')
      .mockImplementationOnce(async (...args) => {
        const outcome = await realInspect(...args);
        // The app locks (and unlocks again) while the check is running.
        clearSessionSecurity();
        SessionKeyVault.set('123456', 'pin');
        return outcome;
      });

    await expect(verifyFalconRecord(account.id)).resolves.not.toBe('ok');
    // Nothing was remembered: the next check reads the slot again.
    await expect(verifyFalconRecord(account.id)).resolves.toBe('ok');
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it('blocks a record whose key derives another address, and does not remember it', async () => {
    const a = (
      await Service.importFalconAccountFromMnemonic(
        await Service.prepareFalconAccount()
      )
    ).account;
    const b = (
      await Service.importFalconAccountFromMnemonic(
        await Service.prepareFalconAccount()
      )
    ).account;
    // A's slot now holds B's entropy.
    mockSecure.set(SECRET(a.id), mockSecure.get(SECRET(b.id))!);
    const inspect = jest.spyOn(AccountSecureStorage, 'inspectSecretSlot');

    await expect(verifyFalconRecord(a.id)).resolves.toBe('mismatch');
    await expect(verifyFalconRecord(a.id)).resolves.toBe('mismatch');
    expect(inspect).toHaveBeenCalledTimes(2);
  });

  it('a record that is not at the expected address reads mismatch, reads no slot and is never a pass', async () => {
    const a = (
      await Service.importFalconAccountFromMnemonic(
        await Service.prepareFalconAccount()
      )
    ).account;
    const b = (
      await Service.importFalconAccountFromMnemonic(
        await Service.prepareFalconAccount()
      )
    ).account;
    const inspect = jest.spyOn(AccountSecureStorage, 'inspectSecretSlot');

    // Checked for B's address, A's record is a mismatch, slot unread.
    await expect(verifyFalconRecord(a.id, b.address)).resolves.toBe('mismatch');
    expect(inspect).not.toHaveBeenCalled();

    // Checked for its own address, it passes.
    await expect(verifyFalconRecord(a.id, a.address)).resolves.toBe('ok');
    expect(inspect).toHaveBeenCalledTimes(1);

    // A remembered pass for A's address is not a pass for another address.
    await expect(verifyFalconRecord(a.id, b.address)).resolves.toBe('mismatch');
    await expect(verifyFalconRecord(a.id, a.address)).resolves.toBe('ok');
    expect(inspect).toHaveBeenCalledTimes(1);
  });

  it('the copy gate checks the address it is given against the record', async () => {
    const a = (
      await Service.importFalconAccountFromMnemonic(
        await Service.prepareFalconAccount()
      )
    ).account;
    const b = (
      await Service.importFalconAccountFromMnemonic(
        await Service.prepareFalconAccount()
      )
    ).account;
    await expect(
      falconAddressCopyRefusal({ ...a, address: b.address })
    ).resolves.toBe(FALCON_RECORD_CHECK_COPY.mismatch);
    await expect(falconAddressCopyRefusal(a)).resolves.toBeNull();
  });

  it('blocks when this device cannot use post-quantum accounts', async () => {
    const { account } = await Service.importFalconAccountFromMnemonic(
      await Service.prepareFalconAccount()
    );
    falconSelfTestHooks.record(false);
    const inspect = jest.spyOn(AccountSecureStorage, 'inspectSecretSlot');
    await expect(verifyFalconRecord(account.id)).resolves.toBe('unavailable');
    expect(inspect).not.toHaveBeenCalled();
  });

  it('reports a missing key', async () => {
    const { account } = await Service.importFalconAccountFromMnemonic(
      await Service.prepareFalconAccount()
    );
    mockSecure.delete(SECRET(account.id));
    await expect(verifyFalconRecord(account.id)).resolves.toBe('missing');
  });

  it('cannot check with the vault locked', async () => {
    const { account } = await Service.importFalconAccountFromMnemonic(
      await Service.prepareFalconAccount()
    );
    SessionKeyVault.clear();
    await expect(verifyFalconRecord(account.id)).resolves.toBe('unreadable');
  });

  it('reports a 64-byte value in a post-quantum slot as unreadable, never a pass', async () => {
    const { account } = await Service.importFalconAccountFromMnemonic(
      await Service.prepareFalconAccount()
    );
    // Replace the slot with a full ed25519 key under the same id.
    const kp = (await import('algosdk')).default.generateAccount();
    mockSecure.delete(SECRET(account.id));
    await AccountSecureStorage.storeAccount(
      {
        ...account,
        type: AccountType.STANDARD,
        mnemonic: '',
      } as never,
      kp.sk
    );
    await expect(verifyFalconRecord(account.id)).resolves.toBe('unreadable');
  });

  it('refuses an account that is not post-quantum', async () => {
    const standard = await Service.createStandardAccount({
      type: AccountType.STANDARD,
    });
    await expect(verifyFalconRecord(standard.id)).rejects.toThrow();
  });
});
