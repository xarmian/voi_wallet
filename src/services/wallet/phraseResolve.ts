/**
 * Which accounts a 25-word phrase controls. One phrase encodes 32 bytes of
 * entropy, which give two accounts: the ed25519 account A (what every wallet
 * restores) and the post-quantum account F (Falcon, derived as
 * go-algorand does). This reads both on Voi and Algorand, searches for
 * accounts rekeyed to F, and decides which to import. It also probes the
 * address Pera Wallet 7.1.0 gave the phrase (F_legacy), which is offered as a
 * watch account only and never enters the decision.
 *
 * Secrets: the entropy and the ed25519 key are zeroed in `finally`; nothing
 * here logs the phrase, the entropy or a key.
 */
import algosdk from 'algosdk';
import AuthAccountDiscovery from '@/services/auth-account-discovery';
import { MultiAccountWalletService } from '@/services/wallet';
import {
  derivePeraLegacyAddress,
  deriveFalcon,
  FalconUnavailableError,
} from '@/services/secure/falcon/falconKeys';
import { whenFalconReady } from '@/services/secure/falcon/falconReady';
import type { NonCanonicalPQAddress } from '@/services/secure/falcon/saltScan';
import type {
  AuthAccountDiscoveryResult,
  NetworkAuthAccount,
} from '@/types/wallet';
import {
  CHAIN_NETWORKS,
  hasAccountState,
  readAccountState,
  type AccountStateFacts,
  type ChainNetwork,
} from './accountState';

export type LookupStatus = 'state' | 'no-state' | 'lookup-failed';

export interface NetworkLookup {
  status: LookupStatus;
  /** The account's auth address, when the read succeeded and it is rekeyed. */
  authAddr?: string;
}

export interface AddressCheck {
  address: string;
  byNetwork: Record<ChainNetwork, NetworkLookup>;
}

export type PhraseImportPlan = 'standard' | 'post-quantum' | 'both';

export type PhraseDecision =
  | {
      kind: 'import';
      plan: PhraseImportPlan;
      why:
        | 'rekeyed-to-post-quantum'
        | 'post-quantum-only'
        | 'standard-only'
        | 'both-have-state'
        | 'post-quantum-unavailable';
    }
  | { kind: 'ask'; couldNotCheck: boolean };

export interface DecisionFacts {
  standard: AddressCheck;
  /** F's status on a network counts the accounts rekeyed to it there. */
  postQuantum: AddressCheck;
  discoveryFailed: boolean;
}

/** The Pera Wallet 7.1.0 address of the phrase, for a watch-only offer. */
export interface LegacyProbe {
  address: NonCanonicalPQAddress;
  status: LookupStatus;
  /** Accounts rekeyed to it. */
  controls: NetworkAuthAccount[];
}

export interface PhraseResolution {
  standard: AddressCheck;
  /** Null when this device can't use post-quantum accounts. */
  postQuantum: (AddressCheck & { salt: number }) | null;
  postQuantumUnavailable: boolean;
  discoveryFailed: boolean;
  /** Accounts rekeyed to F, other than A and accounts already here. */
  rekeyedOffers: NetworkAuthAccount[];
  legacy: LegacyProbe | null;
  decision: PhraseDecision;
}

export interface PhraseResolveDeps {
  lookup: (
    address: string,
    networkId: ChainNetwork
  ) => Promise<AccountStateFacts>;
  /** Searches Voi and Algorand for accounts whose auth address is `address`. */
  discover: (address: string) => Promise<AuthAccountDiscoveryResult>;
  falconReady: () => Promise<boolean>;
  /** Addresses already in the wallet, to leave out of the offers. */
  walletAddresses: () => Promise<ReadonlySet<string>>;
}

const statuses = (check: AddressCheck): LookupStatus[] =>
  CHAIN_NETWORKS.map((n) => check.byNetwork[n].status);

/**
 * The decision table. Any failed read (A or F, on either network) or a failed
 * rekey search makes it ask, saying it couldn't check; it never auto-picks
 * then. Otherwise: A rekeyed to F (either network) imports both; state on
 * both imports both; state on one imports that one; no state asks.
 */
export function decidePhraseImport(facts: DecisionFacts): PhraseDecision {
  const { standard, postQuantum } = facts;
  if (
    facts.discoveryFailed ||
    [...statuses(standard), ...statuses(postQuantum)].includes('lookup-failed')
  ) {
    return { kind: 'ask', couldNotCheck: true };
  }
  if (
    CHAIN_NETWORKS.some(
      (n) => standard.byNetwork[n].authAddr === postQuantum.address
    )
  ) {
    return { kind: 'import', plan: 'both', why: 'rekeyed-to-post-quantum' };
  }
  const standardHasState = statuses(standard).includes('state');
  const postQuantumHasState = statuses(postQuantum).includes('state');
  if (standardHasState && postQuantumHasState) {
    return { kind: 'import', plan: 'both', why: 'both-have-state' };
  }
  if (postQuantumHasState) {
    return { kind: 'import', plan: 'post-quantum', why: 'post-quantum-only' };
  }
  if (standardHasState) {
    return { kind: 'import', plan: 'standard', why: 'standard-only' };
  }
  return { kind: 'ask', couldNotCheck: false };
}

/** The addresses an import plan adds, in import order. */
export function plannedAddresses(
  resolution: PhraseResolution,
  plan: PhraseImportPlan
): string[] {
  const out: string[] = [];
  if (plan !== 'post-quantum') out.push(resolution.standard.address);
  if (plan !== 'standard' && resolution.postQuantum) {
    out.push(resolution.postQuantum.address);
  }
  return out;
}

const defaultDeps: PhraseResolveDeps = {
  lookup: readAccountState,
  discover: (address) =>
    AuthAccountDiscovery.discoverAuthAccounts({
      ledgerAddresses: [address],
      networks: [...CHAIN_NETWORKS],
      includeExisting: true,
      strict: true,
    }),
  falconReady: whenFalconReady,
  walletAddresses: async () => {
    const wallet = await MultiAccountWalletService.readWalletStrict();
    return new Set((wallet?.accounts ?? []).map((a) => a.address));
  },
};

interface Discovered {
  failed: boolean;
  accounts: NetworkAuthAccount[];
}

async function discoverSafely(
  deps: PhraseResolveDeps,
  address: string
): Promise<Discovered> {
  try {
    const result = await deps.discover(address);
    return {
      failed: (result.errors?.length ?? 0) > 0,
      accounts: result.authAccounts,
    };
  } catch {
    return { failed: true, accounts: [] };
  }
}

/** Reads `address` on every network; `rekeyed` counts toward state. */
async function checkAddress(
  deps: PhraseResolveDeps,
  address: string,
  rekeyed: NetworkAuthAccount[] = []
): Promise<AddressCheck> {
  const entries = await Promise.all(
    CHAIN_NETWORKS.map(
      async (networkId): Promise<[ChainNetwork, NetworkLookup]> => {
        const rekeyedHere = rekeyed.filter((a) => a.networkId === networkId);
        try {
          const facts = await deps.lookup(address, networkId);
          return [
            networkId,
            {
              status: hasAccountState(facts, rekeyedHere.length)
                ? 'state'
                : 'no-state',
              authAddr: facts.authAddr,
            },
          ];
        } catch {
          return [networkId, { status: 'lookup-failed' }];
        }
      }
    )
  );
  return {
    address,
    byNetwork: Object.fromEntries(entries) as Record<
      ChainNetwork,
      NetworkLookup
    >,
  };
}

/** The phrase's ed25519 address; the 64-byte key is zeroed. */
function standardAddressOf(mnemonic: string): string {
  const account = algosdk.mnemonicToSecretKey(mnemonic);
  try {
    return account.addr.toString();
  } finally {
    account.sk.fill(0);
  }
}

/**
 * Resolves which accounts `mnemonic` controls. Throws only for a phrase that
 * does not decode; failed lookups are part of the result.
 */
export async function resolvePhrase(
  mnemonic: string,
  overrides: Partial<PhraseResolveDeps> = {}
): Promise<PhraseResolution> {
  const deps: PhraseResolveDeps = { ...defaultDeps, ...overrides };
  const clean = mnemonic.trim().toLowerCase().split(/\s+/).join(' ');
  const standardAddress = standardAddressOf(clean);

  let derived: {
    address: string;
    salt: number;
    legacy: NonCanonicalPQAddress;
  } | null = null;
  if (await deps.falconReady()) {
    const entropy = algosdk.seedFromMnemonic(clean);
    try {
      const falcon = deriveFalcon(entropy);
      derived = {
        address: falcon.address,
        salt: falcon.salt,
        legacy: derivePeraLegacyAddress(entropy),
      };
    } catch (error) {
      if (!(error instanceof FalconUnavailableError)) throw error;
    } finally {
      entropy.fill(0);
    }
  }

  if (!derived) {
    // As today: the standard account only, with no network reads. The
    // restore notice says this device couldn't check for a post-quantum one.
    const none: NetworkLookup = { status: 'no-state' };
    return {
      standard: {
        address: standardAddress,
        byNetwork: Object.fromEntries(
          CHAIN_NETWORKS.map((n) => [n, none])
        ) as Record<ChainNetwork, NetworkLookup>,
      },
      postQuantum: null,
      postQuantumUnavailable: true,
      discoveryFailed: false,
      rekeyedOffers: [],
      legacy: null,
      decision: {
        kind: 'import',
        plan: 'standard',
        why: 'post-quantum-unavailable',
      },
    };
  }

  const [postQuantumRekeyed, legacyRekeyed, standard] = await Promise.all([
    discoverSafely(deps, derived.address),
    discoverSafely(deps, derived.legacy),
    checkAddress(deps, standardAddress),
  ]);
  const [postQuantum, legacyCheck, walletAddresses] = await Promise.all([
    checkAddress(deps, derived.address, postQuantumRekeyed.accounts),
    checkAddress(deps, derived.legacy, legacyRekeyed.accounts),
    deps.walletAddresses().catch(() => new Set<string>()),
  ]);

  const offered = new Set<string>();
  const rekeyedOffers = postQuantumRekeyed.accounts.filter((a) => {
    if (a.address === standardAddress || walletAddresses.has(a.address)) {
      return false;
    }
    if (offered.has(a.address)) return false;
    offered.add(a.address);
    return true;
  });

  // F_legacy is outside the decision table: a failed read here says "couldn't
  // check" in the notice and never forces the A/F choice.
  const legacyStatuses = statuses(legacyCheck);
  const legacyStatus: LookupStatus = legacyStatuses.includes('state')
    ? 'state'
    : legacyRekeyed.failed || legacyStatuses.includes('lookup-failed')
      ? 'lookup-failed'
      : 'no-state';

  return {
    standard,
    postQuantum: { ...postQuantum, salt: derived.salt },
    postQuantumUnavailable: false,
    discoveryFailed: postQuantumRekeyed.failed,
    rekeyedOffers,
    legacy: {
      address: derived.legacy,
      status: legacyStatus,
      controls: legacyRekeyed.accounts,
    },
    decision: decidePhraseImport({
      standard,
      postQuantum,
      discoveryFailed: postQuantumRekeyed.failed,
    }),
  };
}
