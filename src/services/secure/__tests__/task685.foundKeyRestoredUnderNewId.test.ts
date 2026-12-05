// After a forgotten-PIN restore stores a found key's record under a fresh id,
// the restored account (new id) and the found key (registry id) hold the same
// address. The wallet lists that address once, and the found-accounts surface
// offers nothing that would write over the restored account or add a second
// listed copy: the found key reads as already in the wallet (or as unreadable,
// for a key wrapped under the removed PIN), Restore is refused for it, and
// Remove deletes only the found copy. Real storage, wallet service, restorers
// and found-accounts service; only the platform is in memory.
//
// SECURITY NOTE: throwaway keys only; nothing is logged.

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
    multiGet: jest.fn(async (keys: string[]) => keys.map((k) => [k, null])),
    getAllKeys: jest.fn(async () => []),
  },
}));
jest.mock('@/store/walletStore', () => ({
  removePersistedBalanceCaches: jest.fn(async () => {}),
}));

import algosdk from 'algosdk';
import { AccountSecureStorage } from '../AccountSecureStorage';
import { SessionKeyVault } from '../SessionKeyVault';
import {
  readFoundAccountsSummary,
  removeFoundAccount,
  restoreFoundAccount,
  scanFoundAccounts,
} from '../foundAccounts';
import { actionableOf, idsNeedingScan } from '../foundAccountsCount';
import {
  removeOldPinForRestore,
  restoreAccounts,
} from '@/services/backup/restorers';
import type { BackupAccountData } from '@/services/backup/types';
import { MultiAccountWalletService } from '@/services/wallet';
import { AccountType } from '@/types/wallet';
import {
  PIN,
  SECRET,
  authed,
  boot,
  installPrompter,
  mockPlatform,
  readRegistry,
  resetAll,
  unlock,
  writeUnboundKey,
  type Orphan,
} from './fixtures/task478Helpers';

jest.setTimeout(30000);

const NEW_PIN = '654321';

/** A STANDARD backup record whose phrase is in the file; `sk` picks the key. */
function standard(id: string, sk?: Uint8Array): BackupAccountData {
  const kp = sk
    ? algosdk.mnemonicToSecretKey(algosdk.secretKeyToMnemonic(sk))
    : algosdk.generateAccount();
  const address = kp.addr.toString();
  return {
    id,
    address,
    publicKey: Buffer.from(algosdk.decodeAddress(address).publicKey).toString(
      'hex'
    ),
    type: AccountType.STANDARD,
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    hasBackup: true,
  } as BackupAccountData;
}

/**
 * A PIN device whose boot quarantined `id` while the account list still names
 * it: rewrapped under the PIN (`v2`) or a device-key envelope (`formatA`).
 * Then the forgotten-PIN restore of a file holding `file-1` and a record with
 * the found key's id and phrase, and a new PIN. Returns the found key and the
 * id its record was stored under.
 */
async function restoredBesideFoundKey(
  id: string,
  kind: 'v2' | 'formatA'
): Promise<{ orphan: Orphan; storedId: string }> {
  await AccountSecureStorage.setupPin(PIN, 'pin');
  unlock();
  const orphan = await writeUnboundKey(id);
  if (kind === 'v2') {
    await AccountSecureStorage.migrateAccountToV2(id, PIN, 'pin');
  }
  await boot();
  expect(readRegistry()).toEqual([id]);
  expect(await AccountSecureStorage.readAccountListStrict()).toEqual([id]);
  SessionKeyVault.clear();
  AccountSecureStorage.clearPrivateKeyCache();

  const file = [standard('file-1'), standard(id, orphan.sk)];
  await removeOldPinForRestore(file);
  const result = await restoreAccounts(file, { removeOldPin: true });
  expect(result.records.map((r) => [r.id, r.outcome])).toEqual([
    ['file-1', 'added'],
    [id, 'added-new-id'],
  ]);
  const storedId = result.records[1].storedId!;
  expect(storedId).not.toBe(id);

  await AccountSecureStorage.setupPin(NEW_PIN, 'pin');
  SessionKeyVault.set(NEW_PIN, 'pin');
  AccountSecureStorage.clearPrivateKeyCache();
  return { orphan, storedId };
}

const walletAccounts = async () =>
  (await MultiAccountWalletService.readWalletStrict())?.accounts ?? [];

/** The wallet holds `address` once, under `storedId`, with the key `sk`. */
async function expectListedOnce(
  address: string,
  storedId: string,
  sk: Uint8Array
) {
  const atAddress = (await walletAccounts()).filter(
    (account) => account.address === address
  );
  expect(atAddress.map((account) => account.id)).toEqual([storedId]);
  const listed = await AccountSecureStorage.readAccountListStrict();
  expect(listed.sort()).toEqual(['file-1', storedId].sort());
  AccountSecureStorage.clearPrivateKeyCache();
  const key = await AccountSecureStorage.getPrivateKey(storedId);
  expect(Buffer.from(key).equals(Buffer.from(sk))).toBe(true);
}

/** Scan whatever the summary asks for, then read it again. */
async function scannedSummary() {
  const summary = await readFoundAccountsSummary();
  const ids = idsNeedingScan(summary);
  if (ids.length > 0) {
    await authed('scan_found_accounts', (cap) => scanFoundAccounts(ids, cap));
  }
  return readFoundAccountsSummary();
}

let unregister: () => void = () => {};

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  ({ unregister } = installPrompter(true));
});

afterEach(() => {
  unregister();
});

describe('a found key restored under a fresh id by the forgotten-PIN restore', () => {
  it('a key that reads without the PIN: listed once, shown as already in the wallet, Restore refused, and Remove deletes only the found copy', async () => {
    const { orphan, storedId } = await restoredBesideFoundKey(
      'orphan-a',
      'formatA'
    );
    await expectListedOnce(orphan.address, storedId, orphan.sk);

    const summary = await scannedSummary();
    expect(summary.rows).toEqual([
      {
        kind: 'in-wallet',
        id: 'orphan-a',
        address: orphan.address,
        walletLabel: 'orphan-a',
        walletType: AccountType.STANDARD,
        walletKeyUsable: true,
      },
    ]);
    expect(summary.unreadableIds).toEqual([]);
    expect(summary.rows.some((row) => row.kind === 'ready')).toBe(false);
    expect(actionableOf(summary).count).toBe(0);

    // Restore is offered only on a ready row; called anyway, it is refused
    // and the wallet is unchanged.
    const walletBefore = mockPlatform.__kv.get('voi_wallet_metadata');
    const restoredSlot = mockPlatform.__secure.get(SECRET(storedId));
    await expect(
      authed('restore_found_account', (cap) =>
        restoreFoundAccount('orphan-a', orphan.address, cap)
      )
    ).rejects.toThrow('Account already exists in wallet');
    expect(mockPlatform.__kv.get('voi_wallet_metadata')).toBe(walletBefore);
    expect(mockPlatform.__secure.get(SECRET(storedId))).toBe(restoredSlot);
    await expectListedOnce(orphan.address, storedId, orphan.sk);

    // Remove, the one action on the row, deletes the found copy only.
    await authed('remove_found_account', (cap) =>
      removeFoundAccount(['orphan-a'], cap)
    );
    expect(mockPlatform.__secure.get(SECRET('orphan-a'))).toBeUndefined();
    expect(readRegistry()).toEqual([]);
    expect(mockPlatform.__secure.get(SECRET(storedId))).toBe(restoredSlot);
    await expectListedOnce(orphan.address, storedId, orphan.sk);
  });

  it('a key wrapped under the removed PIN: listed once, and the found key reads as unreadable with no row to act on', async () => {
    const { orphan, storedId } = await restoredBesideFoundKey(
      'orphan-v2',
      'v2'
    );
    await expectListedOnce(orphan.address, storedId, orphan.sk);

    const summary = await scannedSummary();
    expect(summary.rows).toEqual([]);
    expect(summary.unreadableIds).toEqual(['orphan-v2']);
    await expectListedOnce(orphan.address, storedId, orphan.sk);
  });
});
