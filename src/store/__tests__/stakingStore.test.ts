/**
 * The staking store: one network's validator list and stakes. A response for
 * another network, from before a wipe, or superseded by a newer request is
 * dropped; loads are shared while in flight, kept for their TTL and backed off
 * after a failure; and a reload that finds the same data keeps the same
 * references, so screens don't re-render.
 */
let mockActive = 'net-a';
const mockLoadValidatorList = jest.fn();
const mockLoadStakerOverview = jest.fn();
const mockLoadNfdName = jest.fn();
const mockLoadValidator = jest.fn();

jest.mock('@/services/network/activeNetwork', () => ({
  getActiveNetworkId: () => mockActive,
}));
jest.mock('@/services/reti/source', () => ({
  retiSourceFor: (networkId: string) =>
    networkId === 'no-reti' ? null : { networkId },
}));
jest.mock('@/services/reti/reads', () => ({
  loadValidatorList: (...args: unknown[]) => mockLoadValidatorList(...args),
  loadStakerOverview: (...args: unknown[]) => mockLoadStakerOverview(...args),
  loadNfdName: (...args: unknown[]) => mockLoadNfdName(...args),
  loadValidator: (...args: unknown[]) => mockLoadValidator(...args),
}));

import { runWipeResets } from '@/services/wipe/gate';
import {
  LIST_TTL_MS,
  ERROR_BACKOFF_MS,
  STAKES_TTL_MS,
  resetStakingSession,
  useStakingStore,
} from '../stakingStore';

const validator = (id: bigint) => ({ id, config: {}, state: {}, pools: [] });

function list(fingerprint = 'f1', ids: bigint[] = [1n, 2n]) {
  return {
    round: 100n,
    validators: Object.freeze(ids.map(validator)),
    skipped: 0,
    pools: new Map(),
    poolsTruncated: false,
    constraints: { maxAlgoPerValidator: 1n },
    mbr: { addStakerMbr: 74100n },
    fingerprint,
    poolsFingerprint: 'p1',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const state = () => useStakingStore.getState();
let now = 1_000_000;

beforeEach(() => {
  mockActive = 'net-a';
  now = 1_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  mockLoadValidatorList.mockReset();
  mockLoadStakerOverview.mockReset();
  mockLoadNfdName.mockReset();
  mockLoadValidator.mockReset();
  resetStakingSession();
});
afterEach(() => jest.restoreAllMocks());

describe('loadValidators', () => {
  it('commits a list for the active network', async () => {
    mockLoadValidatorList.mockResolvedValue(list());
    await state().loadValidators();
    expect(state().listStatus).toBe('ready');
    expect(state().networkId).toBe('net-a');
    expect(state().validators.map((v) => v.id)).toEqual([1n, 2n]);
    expect(state().listFetchedAt).toBe(now);
  });

  it('drops a response that lands after the network changed', async () => {
    const pending = deferred<ReturnType<typeof list>>();
    mockLoadValidatorList.mockReturnValue(pending.promise);
    const load = state().loadValidators();
    mockActive = 'net-b';
    pending.resolve(list());
    await load;
    expect(state().validators).toEqual([]);
    expect(state().listStatus).not.toBe('ready');
  });

  it('drops a response begun before a switch reset, even back on the same network', async () => {
    const pending = deferred<ReturnType<typeof list>>();
    mockLoadValidatorList.mockReturnValue(pending.promise);
    const load = state().loadValidators();
    resetStakingSession();
    pending.resolve(list());
    await load;
    expect(state().validators).toEqual([]);
  });

  it('resets on a wipe and drops a load that was in flight', async () => {
    mockLoadValidatorList.mockResolvedValue(list());
    await state().loadValidators();
    const pending = deferred<ReturnType<typeof list>>();
    mockLoadValidatorList.mockReturnValue(pending.promise);
    const load = state().loadValidators({ force: true });
    runWipeResets();
    expect(state().validators).toEqual([]);
    expect(state().listStatus).toBe('idle');
    pending.resolve(list('f2'));
    await load;
    expect(state().validators).toEqual([]);
  });

  it('starts over when the active network is not the one it holds', async () => {
    mockLoadValidatorList.mockResolvedValue(list());
    await state().loadValidators();
    mockActive = 'net-b';
    const pending = deferred<ReturnType<typeof list>>();
    mockLoadValidatorList.mockReturnValue(pending.promise);
    const load = state().loadValidators();
    // The old network's list is gone before the new one lands.
    expect(state().validators).toEqual([]);
    expect(state().networkId).toBe('net-b');
    pending.resolve(list('f9', [9n]));
    await load;
    expect(state().validators.map((v) => v.id)).toEqual([9n]);
  });

  it('shares a load in flight; a forced one starts its own', async () => {
    const pending = deferred<ReturnType<typeof list>>();
    mockLoadValidatorList.mockReturnValue(pending.promise);
    const a = state().loadValidators();
    const b = state().loadValidators();
    expect(mockLoadValidatorList).toHaveBeenCalledTimes(1);
    mockLoadValidatorList.mockResolvedValue(list('f2'));
    const c = state().loadValidators({ force: true });
    expect(mockLoadValidatorList).toHaveBeenCalledTimes(2);
    pending.resolve(list('f1'));
    await Promise.all([a, b, c]);
    // The older request cannot overwrite the forced one.
    expect(state().listFingerprint).toBe('f2');
  });

  it('keeps a fresh list for its TTL', async () => {
    mockLoadValidatorList.mockResolvedValue(list());
    await state().loadValidators();
    now += LIST_TTL_MS - 1;
    await state().loadValidators();
    expect(mockLoadValidatorList).toHaveBeenCalledTimes(1);
    now += 2;
    await state().loadValidators();
    expect(mockLoadValidatorList).toHaveBeenCalledTimes(2);
  });

  it('backs off after a failure and keeps the stale list visible', async () => {
    mockLoadValidatorList.mockResolvedValue(list());
    await state().loadValidators();
    now += LIST_TTL_MS + 1;
    mockLoadValidatorList.mockRejectedValue(new Error('node down'));
    await state().loadValidators();
    expect(state().listStatus).toBe('error');
    expect(state().listError).toBeTruthy();
    expect(state().validators.map((v) => v.id)).toEqual([1n, 2n]);
    now += ERROR_BACKOFF_MS - 1;
    await state().loadValidators();
    expect(mockLoadValidatorList).toHaveBeenCalledTimes(2);
    now += 2;
    mockLoadValidatorList.mockResolvedValue(list());
    await state().loadValidators();
    expect(mockLoadValidatorList).toHaveBeenCalledTimes(3);
    expect(state().listStatus).toBe('ready');
    expect(state().listError).toBeNull();
  });

  it('keeps the same validators reference when the data has not changed', async () => {
    mockLoadValidatorList.mockResolvedValue(list('same'));
    await state().loadValidators();
    const before = state().validators;
    const constraintsBefore = state().constraints;
    mockLoadValidatorList.mockResolvedValue(list('same'));
    await state().loadValidators({ force: true });
    expect(state().validators).toBe(before);
    expect(state().constraints).toBe(constraintsBefore);
    mockLoadValidatorList.mockResolvedValue(list('changed'));
    await state().loadValidators({ force: true });
    expect(state().validators).not.toBe(before);
  });

  it('does nothing on a network without the capability', async () => {
    mockActive = 'no-reti';
    await state().loadValidators();
    expect(mockLoadValidatorList).not.toHaveBeenCalled();
  });
});

describe('loadMyStakes', () => {
  const ADDR = 'STAKER';
  const overview = (balance = 5n) => ({
    keys: [{ validatorId: 1n, poolId: 1n, poolAppId: 10n }],
    boxExists: true,
    infos: [{ ok: true, info: { balance, totalRewarded: 1n } }],
    ledger: null,
    ledgerError: true,
    pools: new Map(),
  });

  it('commits by address and shares a load in flight', async () => {
    const pending = deferred<ReturnType<typeof overview>>();
    mockLoadStakerOverview.mockReturnValue(pending.promise);
    const a = state().loadMyStakes(ADDR);
    const b = state().loadMyStakes(ADDR);
    expect(mockLoadStakerOverview).toHaveBeenCalledTimes(1);
    pending.resolve(overview());
    await Promise.all([a, b]);
    expect(state().stakesByAddress[ADDR].status).toBe('ready');
    expect(state().stakesByAddress[ADDR].keys).toHaveLength(1);
  });

  it('keeps stakes for their TTL and backs off after a failure', async () => {
    mockLoadStakerOverview.mockResolvedValue(overview());
    await state().loadMyStakes(ADDR);
    now += STAKES_TTL_MS - 1;
    await state().loadMyStakes(ADDR);
    expect(mockLoadStakerOverview).toHaveBeenCalledTimes(1);
    now += 2;
    mockLoadStakerOverview.mockRejectedValue(new Error('down'));
    await state().loadMyStakes(ADDR);
    expect(state().stakesByAddress[ADDR].status).toBe('error');
    now += ERROR_BACKOFF_MS - 1;
    await state().loadMyStakes(ADDR);
    expect(mockLoadStakerOverview).toHaveBeenCalledTimes(2);
    await state().loadMyStakes(ADDR, { force: true });
    expect(mockLoadStakerOverview).toHaveBeenCalledTimes(3);
  });

  it('drops stakes that land after the network changed', async () => {
    const pending = deferred<ReturnType<typeof overview>>();
    mockLoadStakerOverview.mockReturnValue(pending.promise);
    const load = state().loadMyStakes(ADDR);
    mockActive = 'net-b';
    pending.resolve(overview());
    await load;
    expect(state().stakesByAddress[ADDR]?.status).not.toBe('ready');
  });

  it('keeps the same entry when a reload finds nothing new', async () => {
    mockLoadStakerOverview.mockResolvedValue(overview());
    await state().loadMyStakes(ADDR);
    const before = state().stakesByAddress[ADDR];
    mockLoadStakerOverview.mockResolvedValue(overview());
    await state().loadMyStakes(ADDR, { force: true });
    expect(state().stakesByAddress[ADDR].keys).toBe(before.keys);
    expect(state().stakesByAddress[ADDR].infos).toBe(before.infos);
  });
});

describe('loadNfdNames', () => {
  it('loads each name once, four at a time, and drops them on a switch', async () => {
    let inFlight = 0;
    let peak = 0;
    mockLoadNfdName.mockImplementation(
      async (_source: unknown, appId: bigint) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 0));
        inFlight -= 1;
        return `n${appId}.algo`;
      }
    );
    const ids = Array.from({ length: 10 }, (_, i) => ({
      validatorId: BigInt(i + 1),
      nfdAppId: BigInt(100 + i),
    }));
    await state().loadNfdNames(ids);
    expect(peak).toBeLessThanOrEqual(4);
    expect(state().nfdNames['1']).toBe('n100.algo');
    await state().loadNfdNames(ids);
    expect(mockLoadNfdName).toHaveBeenCalledTimes(10);
    resetStakingSession();
    expect(state().nfdNames).toEqual({});
  });
});
