/**
 * Which accounts a 25-word phrase restores: the ed25519 account A, the
 * post-quantum account F, or both, decided from chain state on Voi and
 * Algorand. A failed lookup never auto-picks: the user chooses.
 */
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/wallet', () => ({ MultiAccountWalletService: {} }));

import { NetworkId } from '@/types/network';
import {
  hasAccountState,
  type AccountStateFacts,
} from '@/services/wallet/accountState';
import {
  decidePhraseImport,
  type AddressCheck,
  type DecisionFacts,
  type LookupStatus,
} from '../phraseResolve';

const VOI = NetworkId.VOI_MAINNET;
const ALGO = NetworkId.ALGORAND_MAINNET;
const A = 'A_ADDRESS';
const F = 'F_ADDRESS';

function check(
  address: string,
  voi: LookupStatus,
  algo: LookupStatus,
  authAddr: { voi?: string; algo?: string } = {}
): AddressCheck {
  return {
    address,
    byNetwork: {
      [VOI]: { status: voi, authAddr: authAddr.voi },
      [ALGO]: { status: algo, authAddr: authAddr.algo },
    },
  };
}

function facts(
  a: AddressCheck,
  f: AddressCheck,
  discoveryFailed = false
): DecisionFacts {
  return { standard: a, postQuantum: f, discoveryFailed };
}

const none = (address: string) => check(address, 'no-state', 'no-state');

describe('decidePhraseImport', () => {
  it.each([
    ['Voi', { voi: F }, 'state', 'no-state'],
    ['Algorand', { algo: F }, 'no-state', 'state'],
  ] as const)(
    "A's auth-addr is F on %s: imports both",
    (_net, auth, voi, algo) => {
      const decision = decidePhraseImport(
        facts(
          check(A, voi, algo, auth),
          // F holds nothing itself; A being rekeyed to it is what counts.
          check(F, voi, algo)
        )
      );
      expect(decision).toEqual({
        kind: 'import',
        plan: 'both',
        why: 'rekeyed-to-post-quantum',
      });
    }
  );

  it('only F has state: imports F', () => {
    expect(
      decidePhraseImport(facts(none(A), check(F, 'no-state', 'state')))
    ).toEqual({
      kind: 'import',
      plan: 'post-quantum',
      why: 'post-quantum-only',
    });
  });

  it('only A has state: imports A (as today)', () => {
    expect(
      decidePhraseImport(facts(check(A, 'state', 'no-state'), none(F)))
    ).toEqual({ kind: 'import', plan: 'standard', why: 'standard-only' });
  });

  it('both have state: imports both', () => {
    expect(
      decidePhraseImport(
        facts(check(A, 'state', 'no-state'), check(F, 'no-state', 'state'))
      )
    ).toEqual({ kind: 'import', plan: 'both', why: 'both-have-state' });
  });

  it('neither has state: asks, saying neither has activity', () => {
    expect(decidePhraseImport(facts(none(A), none(F)))).toEqual({
      kind: 'ask',
      couldNotCheck: false,
    });
  });

  it.each([
    ['A on Voi', check(A, 'lookup-failed', 'no-state'), none(F), false],
    ['A on Algorand', check(A, 'no-state', 'lookup-failed'), none(F), false],
    ['F on Voi', none(A), check(F, 'lookup-failed', 'no-state'), false],
    ['F on Algorand', none(A), check(F, 'no-state', 'lookup-failed'), false],
    ['the rekey discovery', none(A), none(F), true],
  ])(
    'a failed lookup of %s asks, saying it could not check',
    (_name, a, f, discoveryFailed) => {
      expect(decidePhraseImport(facts(a, f, discoveryFailed))).toEqual({
        kind: 'ask',
        couldNotCheck: true,
      });
    }
  );

  it('a failed lookup asks even when the other facts would pick', () => {
    // A has state and is rekeyed to F on Voi; Algorand could not be read.
    expect(
      decidePhraseImport(
        facts(
          check(A, 'state', 'lookup-failed', { voi: F }),
          check(F, 'state', 'no-state')
        )
      )
    ).toEqual({ kind: 'ask', couldNotCheck: true });
    expect(
      decidePhraseImport(
        facts(
          check(A, 'state', 'no-state'),
          check(F, 'no-state', 'state'),
          true
        )
      )
    ).toEqual({ kind: 'ask', couldNotCheck: true });
  });

  it('an auth-addr that is not F is not the rekeyed row', () => {
    expect(
      decidePhraseImport(
        facts(check(A, 'state', 'no-state', { voi: 'OTHER' }), none(F))
      )
    ).toEqual({ kind: 'import', plan: 'standard', why: 'standard-only' });
  });
});

describe('hasAccountState', () => {
  const empty: AccountStateFacts = {
    amount: 0n,
    totalAssetsOptedIn: 0,
    totalAppsOptedIn: 0,
    totalCreatedAssets: 0,
    totalCreatedApps: 0,
  };

  it('an empty account has no state', () => {
    expect(hasAccountState(empty)).toBe(false);
    expect(hasAccountState({ ...empty, amount: 0 })).toBe(false);
    expect(hasAccountState(empty, 0)).toBe(false);
  });

  it.each([
    ['a nonzero amount (bigint)', { amount: 1n }],
    ['a nonzero amount (number)', { amount: 1 }],
    ['an asset holding', { totalAssetsOptedIn: 1 }],
    ['an app opt-in', { totalAppsOptedIn: 1 }],
    ['a created asset', { totalCreatedAssets: 1 }],
    ['a created app', { totalCreatedApps: 1 }],
    ['an auth-addr', { authAddr: 'SOME_ADDRESS' }],
  ])('%s is state', (_name, change) => {
    expect(hasAccountState({ ...empty, ...change })).toBe(true);
  });

  it('an account rekeyed to it is state', () => {
    expect(hasAccountState(empty, 1)).toBe(true);
  });
});
