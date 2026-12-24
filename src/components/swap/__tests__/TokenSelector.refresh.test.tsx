import React from 'react';
import { AccessibilityInfo } from 'react-native';
import { act, fireEvent, render } from '@testing-library/react-native';
import { SwapToken } from '@/services/swap/types';
import { NetworkId } from '@/types/network';

type Frame =
  | { kind: 'spinner' }
  | { kind: 'empty' }
  | { kind: 'error' }
  | { kind: 'mount'; id: number }
  | { kind: 'row'; id: number; balance?: string; networkId?: string };

// What the list area rendered since the last clear, in order. The final tree
// alone would miss a frame that was replaced right away.
const mockFrames: Frame[] = [];

jest.mock('@/contexts/ThemeContext', () => ({
  useTheme: () => ({ theme: require('@/constants/themes').lightTheme }),
}));
// Only the empty state has a search icon of this size.
jest.mock('@/components/common/Ionicons', () => ({
  Ionicons: ({ name, size }: { name: string; size: number }) => {
    if (name === 'search' && size === 32) mockFrames.push({ kind: 'empty' });
    return null;
  },
}));
jest.mock('@/components/common/ErrorStateView', () => {
  const { ErrorStateView } = jest.requireActual(
    '@/components/common/ErrorStateView'
  );
  return {
    ErrorStateView: (props: object) => {
      mockFrames.push({ kind: 'error' });
      return <ErrorStateView {...props} />;
    },
  };
});
jest.mock('@/hooks/usePeraAssetDetails', () => ({
  usePeraAssetDetails: () => null,
}));
jest.mock(
  'react-native/Libraries/Components/ActivityIndicator/ActivityIndicator',
  () => ({
    __esModule: true,
    default: () => {
      mockFrames.push({ kind: 'spinner' });
      return null;
    },
  })
);
// Each row asks for its image while it renders, with the row's own data.
jest.mock('@/utils/tokenImages', () => ({
  getTokenImageSource: (
    item: { id: number; balance?: string },
    networkId?: string
  ) => {
    mockFrames.push({
      kind: 'row',
      id: item.id,
      balance: item.balance,
      networkId,
    });
    return { type: 'uri', uri: String(item.id) };
  },
}));
jest.mock('expo-image', () => {
  const { useEffect } = require('react');
  return {
    Image: ({ source }: { source: { uri?: string } }) => {
      const id = Number(source.uri);
      useEffect(() => {
        mockFrames.push({ kind: 'mount', id });
      }, [id]);
      return null;
    },
  };
});

jest.mock('@/store/walletStore', () => ({
  useWalletStore: require('zustand').create(() => ({})),
}));
const mockGetAccountBalance = jest.fn();
jest.mock('@/services/network', () => ({
  NetworkService: {
    getInstance: (networkId: string) => ({
      getAccountBalance: (address: string) =>
        mockGetAccountBalance(networkId, address),
    }),
  },
}));
const mockGetTokens = jest.fn();
jest.mock('@/services/swap', () => ({
  SwapService: {
    getProvider: (networkId: string) => ({
      getTokens: () => mockGetTokens(networkId),
    }),
  },
}));

import { useWalletStore } from '@/store/walletStore';
import { TokenSelector } from '../TokenSelector';

const VOI = NetworkId.VOI_MAINNET;
const ALGORAND = NetworkId.ALGORAND_MAINNET;
const ALGORAND_TEST = 'algorand-testnet';

const token = (id: number, symbol: string): SwapToken => ({
  id,
  symbol,
  name: `Token ${symbol}`,
  decimals: 6,
});
const VOI_TOKENS = [token(11, 'VAA'), token(12, 'VBB')];
const ALGORAND_TOKENS = [token(21, 'GAA'), token(22, 'GBB')];

/** A new balance object: whole token amounts by asset id. */
const holding = (amounts: Record<number, number>) => ({
  amount: 1000000,
  minBalance: 0,
  assets: Object.entries(amounts).map(([id, amount]) => ({
    assetId: Number(id),
    amount: amount * 1000000,
    decimals: 6,
    assetType: 'asa',
  })),
});
type Holding = ReturnType<typeof holding>;

interface AccountState {
  balance?: Holding;
  balanceError?: string | null;
  isBalanceLoading?: boolean;
}
const store = useWalletStore as unknown as {
  setState: (state: object) => void;
  getState: () => { accountStates: Record<string, AccountState> };
};
const patchAccount = (accountId: string, patch: AccountState) => {
  const { accountStates } = store.getState();
  store.setState({
    accountStates: {
      ...accountStates,
      [accountId]: { ...accountStates[accountId], ...patch },
    },
  });
};
const setStoreBalance = (accountId: string, balance: Holding) =>
  act(async () => patchAccount(accountId, { balance }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockLoadAccountBalance = jest.fn();
/**
 * The store's next load. Like the real one it keeps an old error for a moment,
 * and never rejects.
 */
const nextStoreLoad = () => {
  const load = deferred<Holding>();
  // On Algorand nothing asks for it.
  load.promise.catch(() => {});
  mockLoadAccountBalance.mockImplementationOnce(async (accountId: string) => {
    await Promise.resolve();
    patchAccount(accountId, { isBalanceLoading: true, balanceError: null });
    try {
      const balance = await load.promise;
      patchAccount(accountId, { isBalanceLoading: false, balance });
    } catch (error) {
      patchAccount(accountId, {
        isBalanceLoading: false,
        balanceError: (error as Error).message,
      });
    }
  });
  return load;
};

const rowsOf = (id: number) =>
  mockFrames.filter(
    (frame): frame is Extract<Frame, { kind: 'row' }> =>
      frame.kind === 'row' && frame.id === id
  );
const shownBalances = () =>
  mockFrames.flatMap((frame) => (frame.kind === 'row' ? [frame.balance] : []));
const framesOf = (kind: Frame['kind']) =>
  mockFrames.filter((frame) => frame.kind === kind);
const spinners = () => framesOf('spinner');
const mounts = () => mockFrames.filter((frame) => frame.kind === 'mount');
const clearFrames = () => {
  mockFrames.length = 0;
};
/** The list stayed: no spinner in any render, and no row mounted again. */
const expectListKept = () => {
  expect(spinners()).toEqual([]);
  expect(mounts()).toEqual([]);
};

const props = {
  visible: true,
  accountId: 'acc1',
  networkId: VOI as string,
  onClose: jest.fn(),
  onSelect: jest.fn(),
};
type Props = React.ComponentProps<typeof TokenSelector>;
const open = async (overrides: Partial<Props> = {}) => {
  const view = await render(<TokenSelector {...props} {...overrides} />);
  return {
    ...view,
    update: (next: Partial<Props>) =>
      view.rerender(<TokenSelector {...props} {...overrides} {...next} />),
  };
};

let consoleError: jest.SpyInstance;
beforeEach(() => {
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
  clearFrames();
  store.setState({
    wallet: {
      accounts: [
        { id: 'acc1', address: 'ADDR1' },
        { id: 'acc2', address: 'ADDR2' },
      ],
    },
    accountStates: { acc1: { balance: holding({ 11: 5, 21: 5 }) } },
    loadAccountBalance: mockLoadAccountBalance,
  });
  mockLoadAccountBalance.mockReset();
  mockLoadAccountBalance.mockResolvedValue(undefined);
  mockGetTokens.mockReset();
  mockGetTokens.mockImplementation(async (networkId: string) =>
    networkId === VOI ? [...VOI_TOKENS] : [...ALGORAND_TOKENS]
  );
  mockGetAccountBalance.mockReset();
  mockGetAccountBalance.mockImplementation(async () => holding({ 21: 5 }));
});
afterEach(() => consoleError.mockRestore());

describe('a balance refresh on Voi while the picker is open', () => {
  it('keeps the list when the amounts are the same', async () => {
    const view = await open();
    expect(view.getByText('VAA')).toBeTruthy();
    clearFrames();

    await setStoreBalance('acc1', holding({ 11: 5, 21: 5 }));

    expectListKept();
    expect(view.getByText('VAA')).toBeTruthy();
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
    expect(mockGetAccountBalance).not.toHaveBeenCalled();
  });

  it('shows a changed amount in place', async () => {
    const view = await open();
    expect(view.getByText('5')).toBeTruthy();
    clearFrames();

    await setStoreBalance('acc1', holding({ 11: 8 }));

    expect(view.getByText('8')).toBeTruthy();
    expect(view.queryByText('5')).toBeNull();
    expectListKept();
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
  });

  it('moves tokens in and out of the owned list', async () => {
    const view = await open({ ownedOnly: true });
    expect(view.getByText('VAA')).toBeTruthy();
    expect(view.queryByText('VBB')).toBeNull();
    clearFrames();

    await setStoreBalance('acc1', holding({ 11: 5, 12: 3 }));
    expect(view.getByText('VAA')).toBeTruthy();
    expect(view.getByText('VBB')).toBeTruthy();

    await setStoreBalance('acc1', holding({ 11: 0, 12: 3 }));
    expect(view.queryByText('VAA')).toBeNull();
    expect(view.getByText('VBB')).toBeTruthy();

    expect(spinners()).toEqual([]);
    expect(mounts()).toEqual([{ kind: 'mount', id: 12 }]);
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
  });
});

describe('a balance refresh on Algorand while the picker is open', () => {
  it('keeps the list during the new fetch, then shows its amount', async () => {
    const view = await open({ networkId: ALGORAND });
    expect(view.getByText('5')).toBeTruthy();
    expect(mockGetAccountBalance).toHaveBeenCalledTimes(1);
    clearFrames();

    const refetch = deferred<Holding>();
    mockGetAccountBalance.mockReturnValueOnce(refetch.promise);
    await setStoreBalance('acc1', holding({ 21: 6 }));
    expect(mockGetAccountBalance).toHaveBeenCalledTimes(2);
    expect(view.getByText('5')).toBeTruthy();

    await act(async () => refetch.resolve(holding({ 21: 8 })));
    expect(view.getByText('8')).toBeTruthy();
    expectListKept();
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
    expect(mockGetAccountBalance).toHaveBeenCalledTimes(2);
  });

  it('ignores a fetch that lands after a newer one', async () => {
    const view = await open({ networkId: ALGORAND });
    const older = deferred<Holding>();
    const newer = deferred<Holding>();
    mockGetAccountBalance
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);
    clearFrames();
    await setStoreBalance('acc1', holding({ 21: 6 }));
    await setStoreBalance('acc1', holding({ 21: 6 }));

    await act(async () => newer.resolve(holding({ 21: 9 })));
    await act(async () => older.resolve(holding({ 21: 7 })));

    expect(view.getByText('9')).toBeTruthy();
    expect(shownBalances()).not.toContain('7000000');
  });

  it('falls back to the store balance when the fetch fails', async () => {
    const view = await open({ networkId: ALGORAND });
    clearFrames();
    const refetch = deferred<Holding>();
    mockGetAccountBalance.mockReturnValueOnce(refetch.promise);
    await setStoreBalance('acc1', holding({ 21: 6 }));

    await act(async () => refetch.reject(new Error('offline')));

    expect(view.getByText('6')).toBeTruthy();
    expectListKept();
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
  });
});

describe('another account', () => {
  // The first account holds 5, the second 8.
  const cases = [
    ['Voi', VOI, 11],
    ['Algorand', ALGORAND, 21],
  ] as const;

  const prepare = async (networkId: string) => {
    const view = await open({ networkId });
    expect(view.getByText('5')).toBeTruthy();
    const second = deferred<Holding>();
    mockGetAccountBalance.mockReturnValue(second.promise);
    const land = (balance: Holding) =>
      networkId === VOI
        ? setStoreBalance('acc2', balance)
        : act(async () => second.resolve(balance));
    return { view, land };
  };

  it.each(cases)(
    'waits for its own balance when chosen while closed on %s',
    async (_name, networkId, id) => {
      const { view, land } = await prepare(networkId);
      await view.update({ visible: false });
      await view.update({ visible: false, accountId: 'acc2' });
      clearFrames();

      await view.update({ accountId: 'acc2' });
      expect(shownBalances()).toEqual([]);
      expect(spinners()).not.toEqual([]);

      await land(holding({ [id]: 8 }));
      expect(view.getByText('8')).toBeTruthy();
      expect(shownBalances()).not.toContain('5000000');
    }
  );

  it.each(cases)(
    'waits for its own balance when chosen while open on %s',
    async (_name, networkId, id) => {
      const { view, land } = await prepare(networkId);
      clearFrames();

      await view.update({ accountId: 'acc2' });
      expect(shownBalances()).toEqual([]);
      expect(spinners()).not.toEqual([]);

      await land(holding({ [id]: 8 }));
      expect(view.getByText('8')).toBeTruthy();
      expect(shownBalances()).not.toContain('5000000');
      expect(mockGetTokens.mock.calls).toEqual([[networkId]]);
    }
  );
});

describe('another network while the picker is open', () => {
  // To Voi the balance is there at once, so only the tokens hold the list back.
  it.each([
    ['Voi to Algorand', VOI, VOI_TOKENS, ALGORAND, ALGORAND_TOKENS],
    ['Algorand to Voi', ALGORAND, ALGORAND_TOKENS, VOI, VOI_TOKENS],
  ])(
    'never shows the tokens of the first network, from %s',
    async (_name, from, fromTokens, to, toTokens) => {
      const view = await open({ networkId: from });
      expect(view.getByText(fromTokens[0].symbol)).toBeTruthy();
      clearFrames();

      await view.update({ networkId: to });

      expect(view.getByText(toTokens[0].symbol)).toBeTruthy();
      expect(fromTokens.flatMap((t) => rowsOf(t.id))).toEqual([]);
      expect(spinners()).not.toEqual([]);
    }
  );

  it('ignores a late token list of the first network', async () => {
    const voiTokens = deferred<SwapToken[]>();
    mockGetTokens.mockReturnValueOnce(voiTokens.promise);
    const view = await open();
    await view.update({ networkId: ALGORAND });
    expect(view.getByText('GAA')).toBeTruthy();

    await act(async () => voiTokens.resolve(VOI_TOKENS));

    expect(view.getByText('GAA')).toBeTruthy();
    expect(rowsOf(11)).toEqual([]);
  });

  it('never shows a balance fetched from the first network', async () => {
    const view = await open({ networkId: ALGORAND });
    expect(view.getByText('5')).toBeTruthy();
    const second = deferred<Holding>();
    mockGetAccountBalance.mockReturnValueOnce(second.promise);
    clearFrames();

    await view.update({ networkId: ALGORAND_TEST });
    expect(shownBalances()).toEqual([]);
    expect(view.getByText('Loading balances...')).toBeTruthy();

    await act(async () => second.resolve(holding({ 21: 8 })));
    expect(view.getByText('8')).toBeTruthy();
    expect(shownBalances()).not.toContain('5000000');
  });
});

describe('the token list', () => {
  const reopenWithRefresh = async () => {
    const view = await open();
    await view.update({ visible: false });
    const refresh = deferred<SwapToken[]>();
    mockGetTokens.mockReturnValueOnce(refresh.promise);
    clearFrames();

    await view.update({ visible: true });
    expect(view.getByText('VAA')).toBeTruthy();
    expect(mockGetTokens).toHaveBeenCalledTimes(2);
    return { view, refresh };
  };

  it('shows at once on reopen and stays when its refresh fails', async () => {
    const { view, refresh } = await reopenWithRefresh();

    await act(async () => refresh.reject(new Error('boom')));

    expect(view.getByText('VAA')).toBeTruthy();
    expect(view.getByText('VBB')).toBeTruthy();
    expect(spinners()).toEqual([]);
    expect(framesOf('error')).toEqual([]);
  });

  it('gives way to a refresh that finds no tokens', async () => {
    const { view, refresh } = await reopenWithRefresh();

    await act(async () => refresh.resolve([]));

    expect(view.queryByText('VAA')).toBeNull();
    expect(view.getByText('No tokens found')).toBeTruthy();
    expect(view.queryByText('Retry')).toBeNull();
  });

  it('takes a new list from the refresh on reopen', async () => {
    const view = await open();
    await view.update({ visible: false });
    mockGetTokens.mockResolvedValueOnce([...VOI_TOKENS, token(13, 'VCC')]);
    clearFrames();

    await view.update({ visible: true });

    expect(view.getByText('VCC')).toBeTruthy();
    expect(spinners()).toEqual([]);
  });

  it('is not asked for again when the filters change', async () => {
    const view = await open();
    clearFrames();

    await view.update({ excludeTokenId: 11 });
    expect(view.queryByText('VAA')).toBeNull();
    expect(view.getByText('VBB')).toBeTruthy();

    await view.update({ ownedOnly: true });
    expect(view.getByText('VAA')).toBeTruthy();
    expect(view.queryByText('VBB')).toBeNull();

    expect(spinners()).toEqual([]);
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
  });

  it('keeps the order of the array the provider returned', async () => {
    const provided = [...VOI_TOKENS].reverse();
    mockGetTokens.mockResolvedValue(provided);
    const view = await open();
    const symbols = view.getAllByText(/^V[AB]+$/).map((node) => node.children);
    expect(symbols).toEqual([['VAA'], ['VBB']]);
    expect(provided.map((t) => t.id)).toEqual([12, 11]);
  });

  it('is empty, with no Retry, when the provider has no tokens', async () => {
    mockGetTokens.mockResolvedValue([]);
    const view = await open();
    expect(view.getByText('No tokens found')).toBeTruthy();
    expect(view.getByText('No swappable tokens available')).toBeTruthy();
    expect(view.queryByText('Retry')).toBeNull();
  });
});

it('names what it is waiting for', async () => {
  const balance = deferred<Holding>();
  const tokens = deferred<SwapToken[]>();
  mockGetAccountBalance.mockReturnValue(balance.promise);
  mockGetTokens.mockReturnValue(tokens.promise);
  const view = await open({ networkId: ALGORAND });
  expect(view.getByText('Loading balances...')).toBeTruthy();

  await act(async () => balance.resolve(holding({ 21: 5 })));
  expect(view.getByText('Loading tokens...')).toBeTruthy();

  await act(async () => tokens.resolve(ALGORAND_TOKENS));
  expect(view.getByText('GAA')).toBeTruthy();
});

const LIST_FAILED = "We couldn't load the token list.";
const BALANCE_FAILED = "We couldn't load this account's balance.";
const boom = new Error('boom');
type View = Awaited<ReturnType<typeof open>>;
const pressRetry = (view: View) => fireEvent.press(view.getByText('Retry'));
const pressRetryTwice = async (view: View) => {
  const button = view.getByText('Retry');
  await act(async () => {
    await Promise.all([fireEvent.press(button), fireEvent.press(button)]);
  });
};

describe('a token list that fails to load', () => {
  it.each([
    ['Voi', VOI, VOI_TOKENS, 0],
    ['Algorand', ALGORAND, ALGORAND_TOKENS, 1],
  ])(
    'is an error with Retry on %s, never an empty list',
    async (_name, networkId, tokens, balanceLoads) => {
      mockGetTokens.mockRejectedValueOnce(boom);
      const view = await open({ networkId });
      expect(view.getByText(LIST_FAILED)).toBeTruthy();
      expect(view.queryByText('Loading tokens...')).toBeNull();

      const retry = deferred<SwapToken[]>();
      mockGetTokens.mockReturnValueOnce(retry.promise);
      await pressRetry(view);
      expect(view.queryByText(LIST_FAILED)).toBeNull();
      expect(view.getByText('Loading tokens...')).toBeTruthy();

      await act(async () => retry.resolve(tokens));
      expect(view.getByText(tokens[0].symbol)).toBeTruthy();
      expect(framesOf('empty')).toEqual([]);
      expect(mockGetTokens).toHaveBeenCalledTimes(2);
      expect(mockGetAccountBalance).toHaveBeenCalledTimes(balanceLoads);
      expect(mockLoadAccountBalance).not.toHaveBeenCalled();
    }
  );

  it('shows the error again when Retry fails', async () => {
    mockGetTokens.mockRejectedValue(boom);
    const view = await open();
    await pressRetry(view);
    expect(view.getByText(LIST_FAILED)).toBeTruthy();
    expect(mockGetTokens).toHaveBeenCalledTimes(2);
  });

  it('loads anew on reopen, without the old error', async () => {
    mockGetTokens.mockRejectedValueOnce(boom);
    const view = await open();
    await view.update({ visible: false });
    const retry = deferred<SwapToken[]>();
    mockGetTokens.mockReturnValueOnce(retry.promise);
    clearFrames();

    await view.update({ visible: true });
    expect(view.getByText('Loading tokens...')).toBeTruthy();
    expect(framesOf('error')).toEqual([]);

    await act(async () => retry.resolve(VOI_TOKENS));
    expect(view.getByText('VAA')).toBeTruthy();
  });

  it('stays an error when only the account changes', async () => {
    mockGetTokens.mockRejectedValueOnce(boom);
    const view = await open();
    await setStoreBalance('acc2', holding({ 11: 8 }));
    await view.update({ accountId: 'acc2' });
    expect(view.getByText(LIST_FAILED)).toBeTruthy();
  });

  it('is never shown for another network, nor on the way back', async () => {
    mockGetTokens.mockRejectedValueOnce(boom);
    const view = await open();
    expect(view.getByText(LIST_FAILED)).toBeTruthy();
    clearFrames();

    mockGetTokens.mockReturnValue(deferred<SwapToken[]>().promise);
    await view.update({ networkId: ALGORAND });
    await view.update({ networkId: VOI });

    expect(framesOf('error')).toEqual([]);
    expect(view.getByText('Loading tokens...')).toBeTruthy();
  });

  it('is ignored when it lands after a switch of network', async () => {
    const voiTokens = deferred<SwapToken[]>();
    const algorandTokens = deferred<SwapToken[]>();
    mockGetTokens
      .mockReturnValueOnce(voiTokens.promise)
      .mockReturnValueOnce(algorandTokens.promise);
    const view = await open();
    await view.update({ networkId: ALGORAND });

    await act(async () => voiTokens.reject(boom));
    expect(framesOf('error')).toEqual([]);

    await act(async () => algorandTokens.resolve(ALGORAND_TOKENS));
    expect(view.getByText('GAA')).toBeTruthy();
  });
});

describe('a store balance that is missing', () => {
  const openWithout = (state: AccountState = {}) => {
    store.setState({ accountStates: { acc1: state } });
    return open();
  };

  it('is loaded once, and shows its error with a forced Retry', async () => {
    const first = nextStoreLoad();
    const view = await openWithout();
    expect(view.getByText('Loading tokens...')).toBeTruthy();
    expect(mockLoadAccountBalance.mock.calls).toEqual([['acc1']]);

    await act(async () => first.reject(boom));
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();
    expect(mockLoadAccountBalance).toHaveBeenCalledTimes(1);

    const second = nextStoreLoad();
    clearFrames();
    await pressRetry(view);
    expect(mockLoadAccountBalance.mock.calls.slice(1)).toEqual([
      ['acc1', true],
    ]);
    expect(framesOf('error')).toEqual([]);
    expect(view.getByText('Loading tokens...')).toBeTruthy();

    await act(async () => second.resolve(holding({ 11: 7 })));
    expect(view.getByText('7')).toBeTruthy();
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
  });

  it('gives way to the list when the balance arrives by itself', async () => {
    const load = nextStoreLoad();
    const view = await openWithout();
    await act(async () => load.reject(boom));
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();

    await setStoreBalance('acc1', holding({ 11: 7 }));

    expect(view.queryByText(BALANCE_FAILED)).toBeNull();
    expect(view.getByText('7')).toBeTruthy();
  });

  it('is loading, not failed, while another load runs', async () => {
    const view = await openWithout({ isBalanceLoading: true });
    expect(view.getByText('Loading tokens...')).toBeTruthy();
    await act(async () => patchAccount('acc1', { balanceError: 'boom' }));
    expect(framesOf('error')).toEqual([]);
  });

  it('is loaded anew on every opening, without the old error', async () => {
    const load = nextStoreLoad();
    const view = await openWithout({ balanceError: 'boom' });
    expect(framesOf('error')).toEqual([]);
    await act(async () => load.reject(boom));
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();
    await view.update({ visible: false });
    clearFrames();

    const again = nextStoreLoad();
    await view.update({ visible: true });
    expect(mockLoadAccountBalance.mock.calls).toEqual([['acc1'], ['acc1']]);
    expect(framesOf('error')).toEqual([]);

    await act(async () => again.resolve(holding({ 11: 7 })));
    expect(view.getByText('7')).toBeTruthy();
  });

  it('shows no error over a balance it holds', async () => {
    const view = await openWithout({
      balance: holding({ 11: 5 }),
      balanceError: 'boom',
    });
    expect(view.getByText('VAA')).toBeTruthy();
    expect(framesOf('error')).toEqual([]);
    expect(mockLoadAccountBalance).not.toHaveBeenCalled();
  });

  it('keeps the spinner through a double tap until the newest load', async () => {
    const load = nextStoreLoad();
    const view = await openWithout();
    await act(async () => load.reject(boom));
    const older = nextStoreLoad();
    const newer = nextStoreLoad();
    await pressRetryTwice(view);
    clearFrames();

    await act(async () => older.reject(boom));
    expect(framesOf('error')).toEqual([]);

    await act(async () => newer.resolve(holding({ 11: 7 })));
    expect(view.getByText('7')).toBeTruthy();
  });

  it('is not loaded while the picker is closed', async () => {
    store.setState({ accountStates: {} });
    await open({ visible: false });
    expect(mockLoadAccountBalance).not.toHaveBeenCalled();
  });
});

describe('a fetched balance that fails to load', () => {
  beforeEach(() => store.setState({ accountStates: {} }));

  it('is an error, and Retry fetches only the balance again', async () => {
    mockGetAccountBalance.mockRejectedValueOnce(boom);
    const view = await open({ networkId: ALGORAND });
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();

    const retry = deferred<Holding>();
    mockGetAccountBalance.mockReturnValueOnce(retry.promise);
    clearFrames();
    await pressRetry(view);
    expect(framesOf('error')).toEqual([]);
    expect(view.getByText('Loading balances...')).toBeTruthy();

    await act(async () => retry.resolve(holding({ 21: 8 })));
    expect(view.getByText('8')).toBeTruthy();
    expect(mockGetAccountBalance).toHaveBeenCalledTimes(2);
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
    expect(mockLoadAccountBalance).not.toHaveBeenCalled();
  });

  it('is fetched anew on reopen, without the old error', async () => {
    mockGetAccountBalance.mockRejectedValueOnce(boom);
    const view = await open({ networkId: ALGORAND });
    await view.update({ visible: false });
    clearFrames();

    await view.update({ visible: true });
    expect(framesOf('error')).toEqual([]);
    expect(view.getByText('5')).toBeTruthy();
  });

  it('is never shown for another network, nor on the way back', async () => {
    mockGetAccountBalance.mockRejectedValueOnce(boom);
    const view = await open({ networkId: ALGORAND });
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();
    clearFrames();

    mockGetAccountBalance.mockReturnValue(deferred<Holding>().promise);
    await view.update({ networkId: ALGORAND_TEST });
    await view.update({ networkId: ALGORAND });

    expect(framesOf('error')).toEqual([]);
    expect(view.getByText('Loading balances...')).toBeTruthy();
  });

  it('gives way to a balance that lands in the store', async () => {
    mockGetAccountBalance.mockRejectedValue(boom);
    const view = await open({ networkId: ALGORAND });
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();
    clearFrames();

    await setStoreBalance('acc1', holding({ 21: 6 }));

    expect(view.getByText('6')).toBeTruthy();
    expect(framesOf('error')).toEqual([]);
  });

  it('shows at once while the token list still loads', async () => {
    mockGetTokens.mockReturnValue(deferred<SwapToken[]>().promise);
    mockGetAccountBalance.mockRejectedValueOnce(boom);
    const view = await open({ networkId: ALGORAND });
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();
    await pressRetry(view);
    expect(mockGetTokens).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['Voi', VOI],
  ['Algorand', ALGORAND],
])(
  'never shows the balance error of another account on %s',
  async (_name, networkId) => {
    store.setState({ accountStates: {} });
    mockGetAccountBalance.mockRejectedValueOnce(boom);
    const load = nextStoreLoad();
    const view = await open({ networkId });
    await act(async () => load.reject(boom));
    expect(view.getByText(BALANCE_FAILED)).toBeTruthy();
    clearFrames();

    mockGetAccountBalance.mockReturnValue(deferred<Holding>().promise);
    nextStoreLoad();
    nextStoreLoad();
    await view.update({ accountId: 'acc2' });
    await view.update({ accountId: 'acc1' });

    expect(framesOf('error')).toEqual([]);
    expect(spinners()).not.toEqual([]);
  }
);

it.each([
  ['Voi', VOI, VOI_TOKENS],
  ['Algorand', ALGORAND, ALGORAND_TOKENS],
])(
  'shows one error when both loads fail on %s, and one Retry runs both',
  async (_name, networkId, tokens) => {
    store.setState({ accountStates: {} });
    mockGetTokens.mockRejectedValueOnce(boom);
    mockGetAccountBalance.mockRejectedValueOnce(boom);
    const load = nextStoreLoad();
    const view = await open({ networkId });
    await act(async () => load.reject(boom));
    expect(view.getByText(LIST_FAILED)).toBeTruthy();
    expect(view.queryByText(BALANCE_FAILED)).toBeNull();
    expect(view.getAllByText('Retry')).toHaveLength(1);

    const retry = nextStoreLoad();
    await pressRetryTwice(view);
    await act(async () => retry.resolve(holding({ [tokens[0].id]: 5 })));

    expect(view.getByText(tokens[0].symbol)).toBeTruthy();
    expect(view.getByText('5')).toBeTruthy();
    expect(view.queryByText('Retry')).toBeNull();
  }
);

it('announces a failure and drops the message with it', async () => {
  const announce = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions')
    .mockImplementation(() => {});
  mockGetTokens.mockRejectedValue(boom);
  const view = await open();
  expect(announce).toHaveBeenCalledTimes(1);
  expect(announce.mock.calls[0][0]).toContain(LIST_FAILED);

  // The same words again: a new failure.
  await pressRetry(view);
  expect(announce).toHaveBeenCalledTimes(2);
  announce.mockRestore();
});
