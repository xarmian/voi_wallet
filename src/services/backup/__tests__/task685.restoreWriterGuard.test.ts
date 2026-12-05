// Every restore writer the accounts step calls gets the explicit found-key
// guard option from `removeOldPin`. Independently, the writers also guard every
// restore on a device with no PIN. One file
// holds a record for each call site (keyed standard, rekeyed and post-quantum;
// key-less flagged standard, watch, rekeyed, Ledger, remote signer and flagged
// post-quantum). Real storage and Falcon; only the platform is in memory.
//
// SECURITY NOTE: throwaway keys only; nothing is logged.

jest.mock('@/platform', () =>
  require('../../secure/__tests__/fixtures/task478Platform').createTask478Platform()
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
import { AccountSecureStorage } from '@/services/secure/AccountSecureStorage';
import { deriveFalcon } from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import { AccountType } from '@/types/wallet';
import { resetAll } from '../../secure/__tests__/fixtures/task478Helpers';
import { restoreAccounts } from '../restorers';
import type { BackupAccountData } from '../types';

jest.setTimeout(30000);

const hexOf = (address: string) =>
  Buffer.from(algosdk.decodeAddress(address).publicKey).toString('hex');

function base(id: string, address: string) {
  return {
    id,
    address,
    publicKey: hexOf(address),
    label: id,
    color: '#000000',
    isHidden: false,
    createdAt: new Date().toISOString(),
    hasBackup: true,
  };
}

function keyed(id: string, type: AccountType): BackupAccountData {
  const kp = algosdk.generateAccount();
  const address = kp.addr.toString();
  return {
    ...base(id, address),
    type,
    mnemonic: algosdk.secretKeyToMnemonic(kp.sk),
    ...(type === AccountType.REKEYED
      ? { authAddress: algosdk.generateAccount().addr.toString() }
      : {}),
  } as BackupAccountData;
}

function keyedFalcon(id: string): BackupAccountData {
  const entropy = algosdk.generateAccount().sk.slice(0, 32);
  const d = deriveFalcon(entropy);
  return {
    ...base(id, d.address),
    type: AccountType.FALCON,
    mnemonic: algosdk.mnemonicFromSeed(entropy),
    scheme: 'f1',
    salt: d.salt,
  } as unknown as BackupAccountData;
}

function keyless(id: string, extra: object): BackupAccountData {
  return {
    ...base(id, algosdk.generateAccount().addr.toString()),
    ...extra,
  } as unknown as BackupAccountData;
}

/** One record per writer call site in the accounts step. */
function everyCallSite(): BackupAccountData[] {
  return [
    keyed('standard', AccountType.STANDARD),
    keyed('rekeyed', AccountType.REKEYED),
    keyedFalcon('falcon'),
    keyless('standard-flagged', {
      type: AccountType.STANDARD,
      withoutKey: true,
    }),
    keyless('watch', { type: AccountType.WATCH }),
    keyless('rekeyed-keyless', {
      type: AccountType.REKEYED,
      authAddress: algosdk.generateAccount().addr.toString(),
    }),
    keyless('ledger', {
      type: AccountType.LEDGER,
      deviceId: 'ledger-device',
      derivationIndex: 0,
    }),
    keyless('signer', {
      type: AccountType.REMOTE_SIGNER,
      signerDeviceId: 'signer-device',
      pairedAt: new Date().toISOString(),
    }),
    keyless('falcon-flagged', { type: AccountType.FALCON, withoutKey: true }),
  ];
}

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

beforeEach(() => {
  resetAll();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('the restore writers get the explicit found-key guard option from removeOldPin', () => {
  it.each([
    ['with removeOldPin', { removeOldPin: true }, true],
    ['without removeOldPin', {}, false],
    ['with removeOldPin false', { removeOldPin: false }, false],
  ] as const)('%s', async (_label, options, guarded) => {
    const keyedWriter = jest.spyOn(
      AccountSecureStorage,
      'storeAccountForRestore'
    );
    const keylessWriter = jest.spyOn(
      AccountSecureStorage,
      'storeKeylessAccountForRestore'
    );

    const result = await restoreAccounts(everyCallSite(), options);

    expect(result.records.map((r) => [r.id, r.outcome])).toEqual(
      [
        'standard',
        'rekeyed',
        'falcon',
        'standard-flagged',
        'watch',
        'rekeyed-keyless',
        'ledger',
        'signer',
        'falcon-flagged',
      ].map((id) => [id, 'added'])
    );
    const guard = { noInPlaceForQuarantined: guarded };
    expect(keyedWriter.mock.calls.map((call) => call[0].id)).toEqual([
      'standard',
      'rekeyed',
      'falcon',
    ]);
    for (const call of keyedWriter.mock.calls) {
      expect(call[4]).toEqual(guard);
    }
    expect(keylessWriter.mock.calls.map((call) => call[0].id)).toEqual([
      'standard-flagged',
      'watch',
      'rekeyed-keyless',
      'ledger',
      'signer',
      'falcon-flagged',
    ]);
    for (const call of keylessWriter.mock.calls) {
      expect(call[5]).toEqual(guard);
    }
  });
});
