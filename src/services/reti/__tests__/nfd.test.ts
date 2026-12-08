/**
 * The NFD segment check for a type 4 gate: a request to the one NFDomains
 * host the network's config pins, made only when asked, carrying the
 * account's address and the validator's root NFD (public), and nothing kept.
 */
import { renderHook, act } from '@testing-library/react-native';

const mockSetItem = jest.fn();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: (...args: unknown[]) => mockSetItem(...args),
    getItem: async () => null,
    removeItem: async () => {},
  },
}));

const mockExpoFetch = jest.fn();
jest.mock('expo/fetch', () => ({
  fetch: (...args: unknown[]) => mockExpoFetch(...args),
}));

import algosdk from 'algosdk';
import { getNetworkConfig } from '@/services/network/config';
import { findOwnedNfdSegment, nfdApiUrlFor } from '../nfd';
import { READ_TIMEOUT_MS, RetiError } from '../errors';
import { useNfdSegmentCheck } from '@/components/staking/hooks';
import { validatorWith } from './ruleFixtures';

const ADDRESS = algosdk.encodeAddress(new Uint8Array(32).fill(4));
const ROOT = 2714599972n;
const SEGMENT = 2800000001n;

const answer = (body: unknown, status = 200) =>
  Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response);

const owned = (over: object = {}) => ({
  nfds: [
    {
      appID: Number(SEGMENT),
      parentAppID: Number(ROOT),
      owner: ADDRESS,
      ...over,
    },
  ],
});

describe('findOwnedNfdSegment', () => {
  it('asks the pinned host for segments of the root the address owns', async () => {
    const fetchImpl = jest.fn(() => answer(owned()));
    const value = await findOwnedNfdSegment({
      apiUrl: 'https://api.nf.domains',
      rootNfdAppId: ROOT,
      address: ADDRESS,
      fetchImpl,
    });
    expect(value).toBe(SEGMENT);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://api.nf.domains');
    expect(parsed.pathname).toBe('/nfd/v2/search');
    // The address is the only thing about this account sent; the rest is
    // the validator's public root NFD and fixed options.
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      parentAppID: ROOT.toString(),
      owner: ADDRESS,
      state: 'owned',
      view: 'brief',
      limit: '1',
    });
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(init?.credentials).toBe('omit');
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('never follows a redirect, so the request stays on the pinned host', async () => {
    // React Native's own fetch can't refuse a redirect; expo/fetch with
    // 'manual' hands the 3xx back, and it is refused.
    mockExpoFetch.mockImplementationOnce(() => answer(owned()));
    await findOwnedNfdSegment({
      apiUrl: 'https://api.nf.domains',
      rootNfdAppId: ROOT,
      address: ADDRESS,
    });
    expect(mockExpoFetch).toHaveBeenCalledTimes(1);
    const [, init] = mockExpoFetch.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init?.redirect).toBe('manual');
    expect(init?.credentials).toBe('omit');

    const json = jest.fn();
    const fetchImpl = jest.fn(() =>
      Promise.resolve({ ok: false, status: 302, json } as unknown as Response)
    );
    await expect(
      findOwnedNfdSegment({
        apiUrl: 'https://api.nf.domains',
        rootNfdAppId: ROOT,
        address: ADDRESS,
        fetchImpl,
      })
    ).rejects.toMatchObject({ kind: 'readFailed' });
    expect(json).not.toHaveBeenCalled();
  });

  it('is 0 when the address owns no segment', async () => {
    const fetchImpl = jest.fn(() => answer({ nfds: [] }));
    await expect(
      findOwnedNfdSegment({
        apiUrl: 'https://api.nf.domains',
        rootNfdAppId: ROOT,
        address: ADDRESS,
        fetchImpl,
      })
    ).resolves.toBe(0n);
  });

  it.each([
    ['another owner', { owner: algosdk.encodeAddress(new Uint8Array(32)) }],
    ['another root', { parentAppID: 1 }],
    ['no app id', { appID: undefined }],
    ['a bad app id', { appID: -3 }],
  ])('ignores an answer for %s', async (_label, over) => {
    const fetchImpl = jest.fn(() => answer(owned(over)));
    await expect(
      findOwnedNfdSegment({
        apiUrl: 'https://api.nf.domains',
        rootNfdAppId: ROOT,
        address: ADDRESS,
        fetchImpl,
      })
    ).resolves.toBe(0n);
  });

  it('throws on an error status', async () => {
    const fetchImpl = jest.fn(() => answer({}, 500));
    await expect(
      findOwnedNfdSegment({
        apiUrl: 'https://api.nf.domains',
        rootNfdAppId: ROOT,
        address: ADDRESS,
        fetchImpl,
      })
    ).rejects.toThrow();
  });

  it('a body that never arrives times out like a slow answer', async () => {
    jest.useFakeTimers();
    try {
      const fetchImpl = jest.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () => new Promise<never>(() => {}),
        } as unknown as Response)
      );
      const asked = findOwnedNfdSegment({
        apiUrl: 'https://api.nf.domains',
        rootNfdAppId: ROOT,
        address: ADDRESS,
        fetchImpl,
      });
      let outcome: unknown = 'pending';
      asked.then(
        () => {
          outcome = 'answered';
        },
        (error: unknown) => {
          outcome = error;
        }
      );
      await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
      await jest.advanceTimersByTimeAsync(0);
      expect(outcome).toBeInstanceOf(RetiError);
      expect((outcome as RetiError).kind).toBe('timeout');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('findOwnedNfdSegment cancellation', () => {
  it('aborts the request when the deadline passes', async () => {
    jest.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const fetchImpl = jest.fn((_url: string, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return new Promise<never>(() => {});
      });
      const asked = findOwnedNfdSegment({
        apiUrl: 'https://api.nf.domains',
        rootNfdAppId: ROOT,
        address: ADDRESS,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      });
      asked.catch(() => {});
      expect(signal).toBeDefined();
      expect(signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
      await expect(asked).rejects.toBeInstanceOf(RetiError);
      expect(signal?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('nfdApiUrlFor', () => {
  it('is pinned per network in config', () => {
    expect(nfdApiUrlFor('algorand-mainnet')).toBe('https://api.nf.domains');
    expect(nfdApiUrlFor('algorand-testnet')).toBe(
      'https://api.testnet.nf.domains'
    );
    expect(nfdApiUrlFor('voi-mainnet')).toBeNull();
    expect(
      getNetworkConfig('algorand-mainnet').capabilities.reti?.nfdApiUrl
    ).toBe('https://api.nf.domains');
  });
});

describe('useNfdSegmentCheck', () => {
  const validator = validatorWith([[1n]], {
    entryGatingType: 4n,
    entryGatingAssets: [ROOT, 0n, 0n, 0n],
  });
  // The app's request goes through expo/fetch (redirects never followed).
  const fetchSpy = mockExpoFetch;
  beforeEach(() => {
    mockSetItem.mockClear();
    mockExpoFetch.mockReset();
    mockExpoFetch.mockImplementation(() => answer(owned()));
  });

  it('sends nothing until asked; then one request to the pinned host', async () => {
    const { result } = await renderHook(() =>
      useNfdSegmentCheck('algorand-mainnet', validator, ADDRESS)
    );
    expect(result.current.status).toBe('unchecked');
    expect(fetchSpy).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.check();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetchSpy.mock.calls[0][0])).origin).toBe(
      'https://api.nf.domains'
    );
    expect(result.current.status).toBe('met');
    expect(result.current.valueToVerify).toBe(SEGMENT);
    expect(mockSetItem).not.toHaveBeenCalled();
  });

  it('forgets the answer for another account', async () => {
    const { result, rerender } = await renderHook(
      ({ address }: { address: string }) =>
        useNfdSegmentCheck('algorand-mainnet', validator, address),
      { initialProps: { address: ADDRESS } }
    );
    await act(async () => {
      await result.current.check();
    });
    expect(result.current.status).toBe('met');
    await rerender({
      address: algosdk.encodeAddress(new Uint8Array(32).fill(5)),
    });
    expect(result.current.status).toBe('unchecked');
    expect(result.current.valueToVerify).toBe(0n);
  });
});
