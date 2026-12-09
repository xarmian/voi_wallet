// The post-unlock step: the quarantine release runs before the v2 sweep, a
// failed release never stops the sweep, and nothing rejects to the caller.

jest.mock('@/services/secure', () => ({
  AccountSecureStorage: {
    releaseWalletOwnedQuarantinedIds: jest.fn(),
    migrateAllAccountsToV2: jest.fn(),
  },
}));
jest.mock('../index', () => ({
  MultiAccountWalletService: {
    readWalletStrict: jest.fn(),
  },
}));

import { AccountSecureStorage } from '@/services/secure';
import { MultiAccountWalletService } from '../index';
import { runPostUnlockSweep } from '../postUnlockSweep';

const release =
  AccountSecureStorage.releaseWalletOwnedQuarantinedIds as jest.Mock;
const sweep = AccountSecureStorage.migrateAllAccountsToV2 as jest.Mock;
const readWallet = MultiAccountWalletService.readWalletStrict as jest.Mock;

let order: string[];
let warn: jest.SpyInstance;
beforeEach(() => {
  order = [];
  release.mockImplementation(async () => {
    order.push('release');
    return { released: [], mismatched: [] };
  });
  sweep.mockImplementation(async () => {
    order.push('sweep');
  });
  readWallet.mockResolvedValue(null);
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

it('releases wallet-owned quarantine entries, then sweeps', async () => {
  await runPostUnlockSweep();

  expect(order).toEqual(['release', 'sweep']);
  expect(warn).not.toHaveBeenCalled();
});

it('hands the release a reader that reads the wallet strictly', async () => {
  const accounts = [{ id: 'a', type: 'standard', address: 'addr' }];
  readWallet.mockResolvedValue({ accounts });

  await runPostUnlockSweep();

  const reader = release.mock.calls[0][0];
  await expect(reader()).resolves.toEqual(accounts);
  readWallet.mockResolvedValue(null);
  await expect(reader()).resolves.toEqual([]);
});

it('a rejecting release still runs the sweep and warns once', async () => {
  release.mockImplementation(async () => {
    order.push('release');
    throw new Error('registry write failed');
  });

  await expect(runPostUnlockSweep()).resolves.toBeUndefined();

  expect(order).toEqual(['release', 'sweep']);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toBe('[unlock] quarantine release failed:');
});

it('a rejecting sweep does not reject the step', async () => {
  sweep.mockRejectedValue(new Error('sweep failed'));

  await expect(runPostUnlockSweep()).resolves.toBeUndefined();

  expect(release).toHaveBeenCalledTimes(1);
});
