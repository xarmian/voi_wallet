/**
 * resolvePhrase: derives A (ed25519), F (post-quantum) and F_legacy (Pera
 * 7.1.0) from a phrase, reads each on Voi and Algorand, runs the rekey
 * discovery for F and F_legacy, and returns the facts and the decision.
 *
 * SECURITY NOTE: the phrase is the public fixture vector 2; never fund it.
 */
const mockDiscover = jest.fn();
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {
    discoverAuthAccounts: (...args: unknown[]) => mockDiscover(...args),
  },
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));

import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';
import type {
  AuthAccountDiscoveryResult,
  NetworkAuthAccount,
} from '@/types/wallet';
import type { AccountStateFacts } from '@/services/wallet/accountState';
import { InvalidMnemonicError } from '@/types/wallet';
import {
  derivePeraLegacyAddress,
  deriveFalcon,
} from '@/services/secure/falcon/falconKeys';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  entropyOf,
  kat,
} from '@/services/secure/falcon/__tests__/falconFixtures';
import {
  PHRASE_RESOLVE_DEADLINE_MS,
  resolvePhrase,
  type PhraseResolveDeps,
  PhraseCheckNotReadyError,
} from '../phraseResolve';
import { PHRASE_FALCON_NOT_READY_COPY } from '@/services/secure/falcon/postQuantum';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const v = kat.vectors.find((x) => x.id === 2)!;
const MNEMONIC = algosdk.mnemonicFromSeed(entropyOf(v));
const A = v.ed25519Address;
const F = v.falconAddress;
let F_LEGACY: string;

const EMPTY: AccountStateFacts = {
  amount: 0n,
  totalAssetsOptedIn: 0,
  totalAppsOptedIn: 0,
  totalCreatedAssets: 0,
  totalCreatedApps: 0,
};
const FUNDED: AccountStateFacts = { ...EMPTY, amount: 5n };

function authAccount(
  address: string,
  authAddress: string,
  networkId: NetworkId
): NetworkAuthAccount {
  return {
    address,
    authAddress,
    networkId,
    networkName: networkId === VOI ? 'Voi Network' : 'Algorand',
    existsInWallet: false,
  };
}

function discovery(
  accounts: NetworkAuthAccount[],
  failed = false
): AuthAccountDiscoveryResult {
  return {
    authAccounts: accounts,
    ledgerAddresses: [],
    searchedNetworks: [VOI, ALGO],
    totalFound: accounts.length,
    byNetwork: {
      [VOI]: accounts.filter((a) => a.networkId === VOI),
      [ALGO]: accounts.filter((a) => a.networkId === ALGO),
    },
    errors: failed
      ? [{ networkId: ALGO, ledgerAddress: 'X', error: 'down' }]
      : undefined,
  };
}

type Chain = Record<
  string,
  Partial<Record<NetworkId, AccountStateFacts | 'fail'>>
>;

function deps(
  chain: Chain,
  rekeyed: Record<string, NetworkAuthAccount[] | 'fail'> = {},
  extra: Partial<PhraseResolveDeps> = {}
): Partial<PhraseResolveDeps> {
  return {
    falconReady: async () => true,
    walletAddresses: async () => new Set<string>(),
    lookup: jest.fn(async (address: string, networkId: NetworkId) => {
      const got = chain[address]?.[networkId] ?? EMPTY;
      if (got === 'fail') throw new Error('lookup failed');
      return got;
    }),
    discover: jest.fn(async (address: string) => {
      const got = rekeyed[address] ?? [];
      if (got === 'fail') return discovery([], true);
      return discovery(got);
    }),
    ...extra,
  };
}

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
  F_LEGACY = derivePeraLegacyAddress(entropyOf(v));
});
afterEach(() => jest.restoreAllMocks());

describe('resolvePhrase', () => {
  it('derives A, F and F_legacy from the phrase', async () => {
    const r = await resolvePhrase(MNEMONIC, deps({}));
    expect(r.standard.address).toBe(A);
    expect(r.postQuantum?.address).toBe(F);
    expect(r.postQuantum?.salt).toBe(v.salt);
    expect(r.legacy?.address).toBe(F_LEGACY);
    expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: false });
  });

  it('reads A, F and F_legacy on Voi and Algorand', async () => {
    const d = deps({});
    await resolvePhrase(MNEMONIC, d);
    const calls = (d.lookup as jest.Mock).mock.calls.map(
      ([address, net]) => `${address}@${net}`
    );
    expect(calls.sort()).toEqual(
      [A, F, F_LEGACY].flatMap((x) => [`${x}@${VOI}`, `${x}@${ALGO}`]).sort()
    );
  });

  it.each([VOI, ALGO])(
    "A's auth-addr is F on %s: both, and F's rekeyed accounts are offered",
    async (net) => {
      const other = algosdk.generateAccount().addr.toString();
      const r = await resolvePhrase(
        MNEMONIC,
        deps(
          { [A]: { [net]: { ...FUNDED, authAddr: F } } },
          { [F]: [authAccount(A, F, net), authAccount(other, F, net)] }
        )
      );
      expect(r.decision).toEqual({
        kind: 'import',
        plan: 'both',
        why: 'rekeyed-to-post-quantum',
      });
      // A itself is not offered.
      expect(r.rekeyedOffers.map((o) => o.address)).toEqual([other]);
    }
  );

  it('offers exclude addresses already in the wallet, once per address', async () => {
    const inWallet = algosdk.generateAccount().addr.toString();
    const fresh = algosdk.generateAccount().addr.toString();
    const r = await resolvePhrase(
      MNEMONIC,
      deps(
        {},
        {
          [F]: [
            authAccount(inWallet, F, VOI),
            authAccount(fresh, F, VOI),
            authAccount(fresh, F, ALGO),
          ],
        },
        { walletAddresses: async () => new Set([inWallet]) }
      )
    );
    expect(r.rekeyedOffers.map((o) => o.address)).toEqual([fresh]);
    // F controls accounts, so F has state.
    expect(r.decision).toEqual({
      kind: 'import',
      plan: 'post-quantum',
      why: 'post-quantum-only',
    });
  });

  it('a lookup that fails asks with couldNotCheck', async () => {
    const r = await resolvePhrase(
      MNEMONIC,
      deps({ [A]: { [VOI]: FUNDED }, [F]: { [ALGO]: 'fail' } })
    );
    expect(r.postQuantum?.byNetwork[ALGO].status).toBe('lookup-failed');
    expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: true });
  });

  it('a failed discovery for F asks with couldNotCheck', async () => {
    const r = await resolvePhrase(
      MNEMONIC,
      deps({ [A]: { [VOI]: FUNDED } }, { [F]: 'fail' })
    );
    expect(r.discoveryFailed).toBe(true);
    expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: true });
  });

  it('a thrown discovery counts as failed', async () => {
    const r = await resolvePhrase(
      MNEMONIC,
      deps(
        { [A]: { [VOI]: FUNDED } },
        {},
        {
          discover: async () => {
            throw new Error('indexer down');
          },
        }
      )
    );
    expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: true });
  });

  it('zeroes the phrase entropy it derives', async () => {
    const issued: Uint8Array[] = [];
    const real = algosdk.seedFromMnemonic;
    jest.spyOn(algosdk, 'seedFromMnemonic').mockImplementation((m) => {
      const seed = real(m);
      issued.push(seed);
      return seed;
    });
    const sks: Uint8Array[] = [];
    const realSk = algosdk.mnemonicToSecretKey;
    jest.spyOn(algosdk, 'mnemonicToSecretKey').mockImplementation((m) => {
      const account = realSk(m);
      sks.push(account.sk);
      return account;
    });
    await resolvePhrase(MNEMONIC, deps({}));
    expect(issued.length).toBeGreaterThan(0);
    for (const b of [...issued, ...sks]) {
      expect(b.every((x) => x === 0)).toBe(true);
    }
  });
});

describe('the Pera 7.1.0 probe', () => {
  it('state at F_legacy is offered, and never changes the decision', async () => {
    const r = await resolvePhrase(
      MNEMONIC,
      deps({ [A]: { [VOI]: FUNDED }, [F_LEGACY]: { [ALGO]: FUNDED } })
    );
    expect(r.legacy).toEqual({
      address: F_LEGACY,
      status: 'state',
      controls: [],
    });
    expect(r.decision).toEqual({
      kind: 'import',
      plan: 'standard',
      why: 'standard-only',
    });
  });

  it('an account rekeyed to F_legacy is state', async () => {
    const other = algosdk.generateAccount().addr.toString();
    const r = await resolvePhrase(
      MNEMONIC,
      deps({}, { [F_LEGACY]: [authAccount(other, F_LEGACY, VOI)] })
    );
    expect(r.legacy?.status).toBe('state');
    expect(r.legacy?.controls.map((c) => c.address)).toEqual([other]);
    // Its rekeyed accounts are not post-quantum offers.
    expect(r.rekeyedOffers).toEqual([]);
  });

  it('a failed F_legacy lookup reads lookup-failed and does not force ask', async () => {
    const r = await resolvePhrase(
      MNEMONIC,
      deps({ [A]: { [VOI]: FUNDED }, [F_LEGACY]: { [VOI]: 'fail' } })
    );
    expect(r.legacy?.status).toBe('lookup-failed');
    expect(r.decision).toEqual({
      kind: 'import',
      plan: 'standard',
      why: 'standard-only',
    });
  });

  it('a failed F_legacy discovery reads lookup-failed and does not force ask', async () => {
    const r = await resolvePhrase(
      MNEMONIC,
      deps({ [A]: { [VOI]: FUNDED } }, { [F_LEGACY]: 'fail' })
    );
    expect(r.legacy?.status).toBe('lookup-failed');
    expect(r.decision.kind).toBe('import');
  });

  it('nothing at F_legacy reads no-state', async () => {
    const r = await resolvePhrase(MNEMONIC, deps({}));
    expect(r.legacy?.status).toBe('no-state');
  });
});

describe('rekey discovery', () => {
  it('searches F and F_legacy, strictly, on Voi and Algorand', async () => {
    mockDiscover.mockResolvedValue(discovery([]));
    const d = deps({});
    delete d.discover;
    await resolvePhrase(MNEMONIC, d);
    const requests = mockDiscover.mock.calls.map(([req]) => req);
    expect(requests).toHaveLength(2);
    for (const address of [F, F_LEGACY]) {
      expect(requests).toContainEqual({
        ledgerAddresses: [address],
        networks: [VOI, ALGO],
        includeExisting: true,
        strict: true,
      });
    }
  });
});

describe('Falcon unavailable', () => {
  it('resolves A only, with no network lookups, and flags the notice', async () => {
    const d = deps({}, {}, { falconReady: async () => false });
    const r = await resolvePhrase(MNEMONIC, d);
    expect(r.postQuantumUnavailable).toBe(true);
    expect(r.postQuantum).toBeNull();
    expect(r.legacy).toBeNull();
    expect(r.standard.address).toBe(A);
    expect(r.decision).toEqual({
      kind: 'import',
      plan: 'standard',
      why: 'post-quantum-unavailable',
    });
    expect(d.lookup).not.toHaveBeenCalled();
    expect(d.discover).not.toHaveBeenCalled();
  });

  it('a derivation that throws unavailable is the same', async () => {
    const keys = require('@/services/secure/falcon/falconKeys');
    jest.spyOn(keys, 'deriveFalcon').mockImplementation(() => {
      throw new keys.FalconUnavailableError();
    });
    const r = await resolvePhrase(MNEMONIC, deps({}));
    expect(r.postQuantumUnavailable).toBe(true);
    expect(r.decision.kind).toBe('import');
    // The real one still derives F.
    jest.restoreAllMocks();
    expect(deriveFalcon(entropyOf(v)).address).toBe(F);
  });
});

describe('a phrase that does not decode', () => {
  it("a wrong checksum throws the import's InvalidMnemonicError", async () => {
    const words = MNEMONIC.split(' ');
    words[24] = words[24] === 'abandon' ? 'ability' : 'abandon';
    const d = deps({});
    const resolving = resolvePhrase(words.join(' '), d);
    await expect(resolving).rejects.toBeInstanceOf(InvalidMnemonicError);
    await expect(resolving).rejects.toThrow('Invalid mnemonic phrase');
    expect(d.lookup).not.toHaveBeenCalled();
  });
});

describe('the Pera 7.1.0 probe is best-effort', () => {
  it('a derivation that throws reads lookup-failed, never fails the resolve, and zeroes the entropy', async () => {
    const keys = require('@/services/secure/falcon/falconKeys');
    jest.spyOn(keys, 'derivePeraLegacyAddress').mockImplementation(() => {
      throw new Error('KeygenError');
    });
    const issued: Uint8Array[] = [];
    const real = algosdk.seedFromMnemonic;
    jest.spyOn(algosdk, 'seedFromMnemonic').mockImplementation((m) => {
      const seed = real(m);
      issued.push(seed);
      return seed;
    });
    const d = deps({ [A]: { [VOI]: FUNDED } });
    const r = await resolvePhrase(MNEMONIC, d);
    expect(r.legacy).toEqual({
      address: null,
      status: 'lookup-failed',
      controls: [],
    });
    expect(r.postQuantum?.address).toBe(F);
    expect(r.decision).toEqual({
      kind: 'import',
      plan: 'standard',
      why: 'standard-only',
    });
    // Nothing is looked up for an address it doesn't have.
    const looked = (d.lookup as jest.Mock).mock.calls.map(([a]) => a);
    expect(new Set(looked)).toEqual(new Set([A, F]));
    expect(issued.length).toBeGreaterThan(0);
    for (const b of issued) expect(b.every((x) => x === 0)).toBe(true);
  });
});

describe('the overall deadline', () => {
  it('asks with couldNotCheck when the reads outlast it, and ignores late ones', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const d = deps(
      {},
      {},
      {
        deadlineMs: 20,
        lookup: jest.fn(async () => {
          await gate;
          return FUNDED;
        }),
      }
    );
    const r = await resolvePhrase(MNEMONIC, d);
    expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: true });
    expect(r.standard.address).toBe(A);
    expect(r.postQuantum?.address).toBe(F);
    expect(r.rekeyedOffers).toEqual([]);
    expect(r.legacy?.status).toBe('lookup-failed');
    // A late answer changes nothing.
    release();
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: true });
    expect(r.standard.byNetwork[VOI].status).toBe('lookup-failed');
  });

  it('covers the Falcon readiness wait: past it, nothing is chosen and the user is told to try again', async () => {
    let ready!: (ok: boolean) => void;
    const d = deps(
      { [A]: { [VOI]: FUNDED } },
      {},
      {
        deadlineMs: 20,
        falconReady: () =>
          new Promise<boolean>((resolve) => {
            ready = resolve;
          }),
      }
    );
    const outcome = await Promise.race([
      resolvePhrase(MNEMONIC, d).then(
        (resolution) => ({ resolution }),
        (error: unknown) => ({ error })
      ),
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 500)),
    ]);
    expect(outcome).not.toBe('hung');
    // Not an automatic standard-only import, and not "this device can't use
    // post-quantum accounts": the check was only slow.
    expect(outcome).not.toHaveProperty('resolution');
    const { error } = outcome as { error: unknown };
    expect(error).toBeInstanceOf(PhraseCheckNotReadyError);
    expect((error as Error).message).toBe(PHRASE_FALCON_NOT_READY_COPY);
    expect((error as Error).message).not.toMatch(/can't use/);
    expect(d.lookup).not.toHaveBeenCalled();
    expect(d.discover).not.toHaveBeenCalled();
    // A late readiness result starts no read.
    ready(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(d.lookup).not.toHaveBeenCalled();
    expect(d.discover).not.toHaveBeenCalled();
  });

  it('Falcon that reports unavailable in time still gives the standard account with the unavailable notice', async () => {
    const d = deps(
      { [A]: { [VOI]: FUNDED } },
      {},
      { falconReady: () => Promise.resolve(false) }
    );
    const resolution = await resolvePhrase(MNEMONIC, d);
    expect(resolution.postQuantumUnavailable).toBe(true);
    expect(resolution.decision).toEqual({
      kind: 'import',
      plan: 'standard',
      why: 'post-quantum-unavailable',
    });
  });

  it('a deadline that passes during the derivation asks with couldNotCheck and reads nothing', async () => {
    jest.useFakeTimers();
    try {
      const keys = require('@/services/secure/falcon/falconKeys');
      const real = keys.deriveFalcon;
      jest.spyOn(keys, 'deriveFalcon').mockImplementation((entropy) => {
        const derived = real(entropy);
        // The derivation outlasts the deadline.
        jest.advanceTimersByTime(20);
        return derived;
      });
      const d = deps({}, {}, { deadlineMs: 20 });
      const r = await resolvePhrase(MNEMONIC, d);
      expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: true });
      expect(r.postQuantum?.address).toBe(F);
      expect(d.lookup).not.toHaveBeenCalled();
      expect(d.discover).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('defaults to 45 s', () => {
    expect(PHRASE_RESOLVE_DEADLINE_MS).toBe(45_000);
  });
});
