/**
 * A non-canonical post-quantum address (a salt-scan hit, or the Pera 7.1.0
 * address) is watch-only: it reaches the wallet only through addWatchAccount,
 * never the post-quantum create or import path, a rekey target or a signing
 * route.
 *
 * SECURITY NOTE: public fixture vector 2 only; never fund it.
 */
const mockWallet = {
  addWatchAccount: jest.fn(async (req: { address: string }) => ({
    id: 'watch',
    address: req.address,
  })),
  importAuthAccount: jest.fn(),
  createFalconAccount: jest.fn(),
  importFalconAccountFromMnemonic: jest.fn(),
  importStandardAccount: jest.fn(),
  updateAccountMetadata: jest.fn(),
};
const mockTransactions = {
  buildRekeyTransaction: jest.fn(),
  assertSignsAfterRekey: jest.fn(),
};
const mockKeyManager = {
  resolveSigningRoute: jest.fn(),
  signTransaction: jest.fn(),
};
jest.mock('@/services/network', () => ({ NetworkService: {} }));
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: { getState: () => ({ postQuantumEnabled: true }) },
}));
jest.mock('@/services/auth-account-discovery', () => ({
  __esModule: true,
  default: {},
}));
jest.mock('@/services/wallet', () => ({
  get MultiAccountWalletService() {
    return mockWallet;
  },
}));
jest.mock('@/services/transactions', () => ({
  get TransactionService() {
    return mockTransactions;
  },
}));
jest.mock('@/services/secure/keyManager', () => ({
  get SecureKeyManager() {
    return mockKeyManager;
  },
}));

import algosdk from 'algosdk';
import { NetworkId } from '@/types/network';
import { AccountType } from '@/types/wallet';
import type { AccountStateFacts } from '@/services/wallet/accountState';
import { runFalconSelfTest } from '@/services/secure/falcon/selfTest';
import {
  runSaltScan,
  saltScanCandidates,
} from '@/services/secure/falcon/saltScan';
import { derivePeraLegacyAddress } from '@/services/secure/falcon/falconKeys';
import {
  entropyOf,
  fromHex,
  kat,
} from '@/services/secure/falcon/__tests__/falconFixtures';
import { resolvePhrase } from '../phraseResolve';
import { addNonCanonicalWatchAccount } from '../nonCanonicalWatch';
import { addLegacyWatch, addScanHitWatch } from '../postQuantumRestore';
import { useRestoreNoticeStore } from '@/store/restoreNoticeStore';

const EMPTY: AccountStateFacts = {
  amount: 0n,
  totalAssetsOptedIn: 0,
  totalAppsOptedIn: 0,
  totalCreatedAssets: 0,
  totalCreatedApps: 0,
};
const FUNDED: AccountStateFacts = { ...EMPTY, amount: 7n };
const v = kat.vectors.find((x) => x.id === 2)!;

beforeAll(async () => {
  expect((await runFalconSelfTest()).ok).toBe(true);
});

function expectOnlyWatched(addresses: string[]) {
  for (const address of addresses) {
    expect(mockWallet.addWatchAccount).toHaveBeenCalledWith(
      expect.objectContaining({ type: AccountType.WATCH, address })
    );
  }
  const everything = [
    mockWallet.importAuthAccount,
    mockWallet.createFalconAccount,
    mockWallet.importFalconAccountFromMnemonic,
    mockWallet.importStandardAccount,
    mockTransactions.buildRekeyTransaction,
    mockTransactions.assertSignsAfterRekey,
    mockKeyManager.resolveSigningRoute,
    mockKeyManager.signTransaction,
  ];
  for (const fn of everything) {
    const seen = JSON.stringify(fn.mock.calls);
    for (const address of addresses) {
      expect(seen).not.toContain(address);
    }
  }
}

describe('non-canonical addresses are watch-only', () => {
  it('a salt-scan hit reaches only addWatchAccount', async () => {
    const pk = fromHex(v.falconPublicKey);
    const candidates = await saltScanCandidates(pk, v.salt);
    const result = await runSaltScan({
      publicKey: pk,
      canonicalSalt: v.salt,
      lookup: async (address) =>
        address === candidates[2].address ? FUNDED : EMPTY,
    });
    expect(result.hits).toHaveLength(2);
    useRestoreNoticeStore.getState().publish({
      source: 'phrase',
      added: [],
      alreadyPresent: [],
      postQuantumUnavailable: false,
      rekeyedOffers: [],
      legacy: null,
      scans: [
        {
          accountId: 'pq',
          address: v.falconAddress,
          state: 'complete',
          hits: result.hits,
          addedHits: [],
        },
      ],
    });
    await addScanHitWatch('pq', result.hits[0]);
    expectOnlyWatched([candidates[2].address]);
    expect(useRestoreNoticeStore.getState().notice!.scans[0].addedHits).toEqual(
      [candidates[2].address]
    );
  });

  it('the Pera 7.1.0 address reaches only addWatchAccount, never a post-quantum record', async () => {
    const entropy = entropyOf(v);
    const legacy = derivePeraLegacyAddress(entropy);
    const mnemonic = algosdk.mnemonicFromSeed(entropy);
    const r = await resolvePhrase(mnemonic, {
      falconReady: async () => true,
      walletAddresses: async () => new Set(),
      lookup: async (address) => (address === legacy ? FUNDED : EMPTY),
      discover: async () => ({
        authAccounts: [],
        ledgerAddresses: [],
        searchedNetworks: [NetworkId.VOI_MAINNET, NetworkId.ALGORAND_MAINNET],
        totalFound: 0,
        voiAccounts: [],
        algorandAccounts: [],
      }),
    });
    expect(r.legacy?.status).toBe('state');
    // Nothing at A or F: the decision asks; the legacy address is no option.
    expect(r.decision).toEqual({ kind: 'ask', couldNotCheck: false });
    useRestoreNoticeStore.getState().publish({
      source: 'phrase',
      added: [],
      alreadyPresent: [],
      postQuantumUnavailable: false,
      rekeyedOffers: [],
      legacy: { ...r.legacy!, controlsCount: 0, added: false } as never,
      scans: [],
    });
    await addLegacyWatch();
    expectOnlyWatched([legacy]);
  });

  it('the watch helper labels the origin', async () => {
    const [hit] = await saltScanCandidates(fromHex(v.falconPublicKey), v.salt);
    await addNonCanonicalWatchAccount(hit.address, {
      origin: 'salt-scan',
      salt: hit.salt,
    });
    expect(mockWallet.addWatchAccount).toHaveBeenCalledWith({
      type: AccountType.WATCH,
      address: hit.address,
      label: `Post-quantum watch (salt ${hit.salt})`,
      notes: expect.stringContaining("can't sign"),
    });
  });
});
