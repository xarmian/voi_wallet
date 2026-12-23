/**
 * useStakingSubmit after a confirmed send: the stakes and the validator list
 * are both reloaded, so the validator's totals don't lag the person's own
 * stake. A send that may have gone through is treated as sent: refreshed,
 * and the flow left, so the group can't be built and sent again. A network
 * switch since the build sends nothing and leaves the flow where it is.
 */
import { act, renderHook } from '@testing-library/react-native';
import { Alert } from 'react-native';
import Toast from 'react-native-toast-message';
import { AppLockSignal } from '@/services/secure/appLockState';
import {
  TransactionMaybeSubmittedError,
  TransactionPendingError,
} from '@/types/network';
import { PENDING_TRANSACTION_ALERT } from '@/utils/errorMapping';

const mockLoadMyStakes = jest.fn();
const mockLoadValidators = jest.fn();
const mockSubmitTransaction = jest.fn(
  async (
    _signed: Uint8Array[]
  ): Promise<{ txId: string; confirmed: boolean }> => ({
    txId: 'TXIDTXIDTXIDTXIDTXID',
    confirmed: true,
  })
);
const mockDispatch = jest.fn();
const mockLoadAccountBalance = jest.fn();
const mockRefreshAllBalances = jest.fn();
const mockAssertActiveNetwork = jest.fn();

jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ dispatch: mockDispatch }),
  CommonActions: { reset: jest.fn((x: unknown) => x) },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ submitTransaction: mockSubmitTransaction }),
  },
}));
jest.mock('@/services/network/activeNetwork', () => ({
  NetworkChangedError: class extends Error {},
  assertActiveNetwork: (...args: unknown[]) => mockAssertActiveNetwork(...args),
}));
jest.mock('@/services/auth/flowLapse', () => ({
  FLOW_LAPSE_TITLE: '',
  FLOW_WITHHELD_BEFORE_SEND_MESSAGE: '',
  flowLapsedSince: () => false,
}));
jest.mock('@/store/stakingStore', () => ({
  useStakingStore: (
    select: (s: {
      loadMyStakes: typeof mockLoadMyStakes;
      loadValidators: typeof mockLoadValidators;
    }) => unknown
  ) =>
    select({
      loadMyStakes: mockLoadMyStakes,
      loadValidators: mockLoadValidators,
    }),
}));
jest.mock('@/store/walletStore', () => ({
  useWalletStore: {
    getState: () => ({
      loadAccountBalance: mockLoadAccountBalance,
      refreshAllBalances: mockRefreshAllBalances,
    }),
  },
}));

import { useStakingSubmit } from '../useStakingSubmit';

const { NetworkChangedError: MockNetworkChangedError } = jest.requireMock(
  '@/services/network/activeNetwork'
) as { NetworkChangedError: new (message: string) => Error };

async function submitOnce(): Promise<boolean> {
  const { result } = await renderHook(() =>
    useStakingSubmit({
      networkId: 'algorand-testnet' as never,
      address: 'ADDR',
      accountId: 'acct-1',
      what: 'Stake',
    })
  );
  let ok = false;
  await act(async () => {
    ok = await result.current({ signedTransactions: [new Uint8Array([1])] });
  });
  return ok;
}

/** Every refresh a settled or unsettled send runs, called `times` times. */
function expectRefreshed(times: number) {
  expect(mockLoadMyStakes).toHaveBeenCalledTimes(times);
  expect(mockLoadValidators).toHaveBeenCalledTimes(times);
  expect(mockLoadAccountBalance).toHaveBeenCalledTimes(times);
  expect(mockRefreshAllBalances).toHaveBeenCalledTimes(times);
  if (times > 0) {
    expect(mockLoadMyStakes).toHaveBeenLastCalledWith('ADDR', { force: true });
    expect(mockLoadValidators).toHaveBeenLastCalledWith({ force: true });
    expect(mockLoadAccountBalance).toHaveBeenLastCalledWith('acct-1', true);
    expect(mockRefreshAllBalances).toHaveBeenLastCalledWith({ force: true });
  }
}

describe('useStakingSubmit', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    AppLockSignal.setUnlocked(true);
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
    alert.mockRestore();
  });

  it('reloads the validator list, not only the stakes, after a confirmed send', async () => {
    const ok = await submitOnce();
    expect(ok).toBe(true);
    expect(mockLoadMyStakes).toHaveBeenCalledWith('ADDR', { force: true });
    expect(mockLoadValidators).toHaveBeenCalledWith({ force: true });
    expect(mockRefreshAllBalances).toHaveBeenCalledWith({ force: true });
  });

  it.each([
    ['not confirmed yet', () => new TransactionPendingError('TXID')],
    ['may have been submitted', () => new TransactionMaybeSubmittedError()],
  ])(
    'an unsettled send (%s) is treated as sent: refreshed now and later, and the flow is left',
    async (_label, makeError) => {
      const error = makeError();
      mockSubmitTransaction.mockRejectedValueOnce(error);
      const ok = await submitOnce();
      // True: the screen keeps the group, so it can't be built and sent again.
      expect(ok).toBe(true);
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert.mock.calls[0][1]).toEqual(
        expect.stringContaining('transaction history')
      );
      expectRefreshed(1);
      expect(mockDispatch).toHaveBeenCalledTimes(1);
      await act(async () => {
        jest.advanceTimersByTime(5000);
      });
      expectRefreshed(2);
    }
  );

  it.each([
    [true, 'Stake confirmed'],
    [false, PENDING_TRANSACTION_ALERT.title],
  ])(
    'an outcome that arrives after a lock waits for the unlock: confirmed=%s',
    async (confirmed, text1) => {
      mockSubmitTransaction.mockImplementationOnce(async () => {
        AppLockSignal.setUnlocked(false);
        return { txId: 'TXID', confirmed };
      });
      expect(await submitOnce()).toBe(true);
      expect(mockDispatch).toHaveBeenCalledTimes(1);
      expect(Toast.show).not.toHaveBeenCalled();
      await act(async () => AppLockSignal.setUnlocked(true));
      expect(Toast.show).toHaveBeenCalledTimes(1);
      expect(Toast.show).toHaveBeenCalledWith(
        expect.objectContaining({
          text1,
          text2: expect.stringContaining('Transaction TXID'),
        })
      );
    }
  );

  it('a network switch since the build says so, sends nothing, and stays in the flow', async () => {
    mockAssertActiveNetwork.mockImplementationOnce(() => {
      throw new MockNetworkChangedError('The network changed.');
    });
    const ok = await submitOnce();
    expect(ok).toBe(false);
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith('Stake failed', 'The network changed.');
    expectRefreshed(0);
    expect(mockDispatch).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expectRefreshed(0);
  });
});
