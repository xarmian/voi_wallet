/**
 * useStakingSubmit after a confirmed send: the stakes and the validator list
 * are both reloaded, so the validator's totals don't lag the person's own
 * stake.
 */
import { act, renderHook } from '@testing-library/react-native';

const mockLoadMyStakes = jest.fn();
const mockLoadValidators = jest.fn();
const mockSubmitTransaction = jest.fn(async (_signed: Uint8Array[]) => ({
  txId: 'TXIDTXIDTXIDTXIDTXID',
  confirmed: true,
}));

jest.mock('react-native-toast-message', () => ({ show: jest.fn() }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ dispatch: jest.fn() }),
  CommonActions: { reset: jest.fn((x: unknown) => x) },
}));
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: () => ({ submitTransaction: mockSubmitTransaction }),
  },
}));
jest.mock('@/services/network/activeNetwork', () => ({
  NetworkChangedError: class extends Error {},
  assertActiveNetwork: jest.fn(),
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
      loadAccountBalance: jest.fn(),
      refreshAllBalances: jest.fn(),
    }),
  },
}));

import { useStakingSubmit } from '../useStakingSubmit';

describe('useStakingSubmit', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reloads the validator list, not only the stakes, after a confirmed send', async () => {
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
    expect(ok).toBe(true);
    expect(mockLoadMyStakes).toHaveBeenCalledWith('ADDR', { force: true });
    expect(mockLoadValidators).toHaveBeenCalledWith({ force: true });
  });
});
