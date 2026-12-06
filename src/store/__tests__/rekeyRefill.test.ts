// After a rekey invalidation clears the display status, every account's
// status on the active network is read again, and the active account's
// balance is reloaded, so labels refill instead of staying blank.
import { renderHook } from '@testing-library/react-native';
import { invalidateRekeyStatus } from '@/services/wallet/rekeyStatusInvalidation';
import {
  issueRekeyObservation,
  stampRekeyInfo,
} from '@/services/network/rekeyObservation';
import {
  clearRekeyDisplayStatus,
  recordRekeyObservation,
  useRekeyDisplayStatus,
} from '@/store/rekeyDisplayStatus';
import { startRekeyRefill } from '../rekeyRefill';

const mockEnsure = jest.fn(
  async (_address: string, _networks?: string[]) => {}
);
jest.mock('@/services/wallet/networkRekeyStatus', () => ({
  networkRekeyStatus: {
    ensure: (address: string, networks?: string[]) =>
      mockEnsure(address, networks),
  },
}));

const mockLoadAccountBalance = jest.fn(
  async (_id: string, _force?: boolean) => {}
);
let mockWallet: {
  accounts: { id: string; address: string }[];
  activeAccountId: string;
} | null = null;
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      wallet: mockWallet,
      loadAccountBalance: (id: string, force?: boolean) =>
        mockLoadAccountBalance(id, force),
    }),
  },
}));

let mockActive = 'algorand-mainnet';
jest.mock('@/services/network/activeNetwork', () => ({
  getActiveNetworkId: () => mockActive,
}));

let stop: (() => void) | undefined;
beforeEach(() => {
  jest.useFakeTimers();
  mockEnsure.mockReset().mockResolvedValue(undefined);
  mockLoadAccountBalance.mockReset().mockResolvedValue(undefined);
  clearRekeyDisplayStatus();
  mockActive = 'algorand-mainnet';
  mockWallet = {
    accounts: [
      { id: 'a', address: 'ADDR_A' },
      { id: 'b', address: 'ADDR_B' },
    ],
    activeAccountId: 'b',
  };
});
afterEach(() => {
  stop?.();
  stop = undefined;
  jest.useRealTimers();
});

it('reads every account on the active network, after the display clear, and reloads the active balance', async () => {
  // A known status before the invalidation.
  recordRekeyObservation(
    'ADDR_A',
    'algorand-mainnet',
    stampRekeyInfo({ isRekeyed: false }, issueRekeyObservation())
  );
  stop = startRekeyRefill();
  invalidateRekeyStatus();
  // Nothing in the invalidation's own turn: the display status clears first.
  expect(mockEnsure).not.toHaveBeenCalled();
  expect(mockLoadAccountBalance).not.toHaveBeenCalled();

  // A failed read records unknown only where nothing is known: it shows
  // only if the read ran after the clear.
  mockEnsure.mockImplementation(async (address, networks) => {
    recordRekeyObservation(address, networks![0], null);
  });
  jest.advanceTimersByTime(0);
  const { result } = await renderHook(() =>
    useRekeyDisplayStatus('ADDR_A', 'algorand-mainnet')
  );
  expect(result.current?.status).toBe('unknown');

  expect(mockEnsure.mock.calls).toEqual([
    ['ADDR_A', ['algorand-mainnet']],
    ['ADDR_B', ['algorand-mainnet']],
  ]);
  expect(mockLoadAccountBalance.mock.calls).toEqual([['b', true]]);
});

it('reads the network that is active when it runs', () => {
  stop = startRekeyRefill();
  invalidateRekeyStatus();
  mockActive = 'voi-mainnet';
  jest.advanceTimersByTime(0);
  expect(mockEnsure.mock.calls.map(([, networks]) => networks)).toEqual([
    ['voi-mainnet'],
    ['voi-mainnet'],
  ]);
});

it('invalidations in one turn refill once', () => {
  stop = startRekeyRefill();
  invalidateRekeyStatus();
  invalidateRekeyStatus();
  jest.advanceTimersByTime(0);
  expect(mockEnsure).toHaveBeenCalledTimes(2);
  expect(mockLoadAccountBalance).toHaveBeenCalledTimes(1);
});

it('stopping it ends the refills, including one already scheduled', () => {
  stop = startRekeyRefill();
  invalidateRekeyStatus();
  stop();
  jest.advanceTimersByTime(0);
  invalidateRekeyStatus();
  jest.advanceTimersByTime(0);
  expect(mockEnsure).not.toHaveBeenCalled();
  expect(mockLoadAccountBalance).not.toHaveBeenCalled();
});

it('does nothing without a wallet, and a failed read or reload never escapes', async () => {
  stop = startRekeyRefill();
  mockWallet = null;
  invalidateRekeyStatus();
  jest.advanceTimersByTime(0);
  expect(mockEnsure).not.toHaveBeenCalled();
  expect(mockLoadAccountBalance).not.toHaveBeenCalled();

  mockWallet = {
    accounts: [{ id: 'a', address: 'ADDR_A' }],
    activeAccountId: 'a',
  };
  mockEnsure.mockRejectedValue(new Error('offline'));
  mockLoadAccountBalance.mockRejectedValue(new Error('offline'));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  invalidateRekeyStatus();
  jest.advanceTimersByTime(0);
  await Promise.resolve();
  await Promise.resolve();
  expect(mockEnsure).toHaveBeenCalledWith('ADDR_A', ['algorand-mainnet']);
  expect(mockLoadAccountBalance).toHaveBeenCalledWith('a', true);
  warn.mockRestore();
});
