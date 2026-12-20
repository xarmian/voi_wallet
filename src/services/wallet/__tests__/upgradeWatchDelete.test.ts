import { MultiAccountWalletService } from '@/services/wallet';
import type { Wallet } from '@/types/wallet';
import { watchEntryAlreadyRemoved } from '../upgradeWatchDelete';

jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { readWalletStrict: jest.fn() },
}));

const readWalletStrict = jest.mocked(
  MultiAccountWalletService.readWalletStrict
);

describe('watchEntryAlreadyRemoved', () => {
  it('confirms removal when neither the ID nor the address is present', async () => {
    readWalletStrict.mockResolvedValueOnce({
      accounts: [{ id: 'other', address: 'other-address' }],
    } as Wallet);

    await expect(watchEntryAlreadyRemoved('watch-id', 'address')).resolves.toBe(
      true
    );
  });

  it('refuses when the ID is still present at a different address', async () => {
    readWalletStrict.mockResolvedValueOnce({
      accounts: [{ id: 'watch-id', address: 'other-address' }],
    } as Wallet);

    await expect(watchEntryAlreadyRemoved('watch-id', 'address')).resolves.toBe(
      false
    );
  });

  it('refuses when another account has the address', async () => {
    readWalletStrict.mockResolvedValueOnce({
      accounts: [{ id: 'other', address: 'address' }],
    } as Wallet);

    await expect(watchEntryAlreadyRemoved('watch-id', 'address')).resolves.toBe(
      false
    );
  });

  it('refuses when there is no wallet', async () => {
    readWalletStrict.mockResolvedValueOnce(null);

    await expect(watchEntryAlreadyRemoved('watch-id', 'address')).resolves.toBe(
      false
    );
  });

  it('propagates a failed strict read', async () => {
    const error = new Error('wallet read failed');
    readWalletStrict.mockRejectedValueOnce(error);

    await expect(watchEntryAlreadyRemoved('watch-id', 'address')).rejects.toBe(
      error
    );
  });
});
