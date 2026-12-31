import { MultiAccountWalletService } from '@/services/wallet';
import { SecureKeyManager as Keys } from '@/services/secure/keyManager';
import { resolveProposalEligibility } from '../utils';
jest.mock('@/services/secure/keyManager', () => ({
  SecureKeyManager: { getSigningInfo: jest.fn() },
}));
/**
 * TASK-240 / HT-249 — config-gated WalletConnect chain approval.
 *
 * `approveSession`'s chain policy is gated on the experimentalStore
 * `allowUnsupportedNetworks` flag (default OFF):
 *   - OFF (default, typical users) → STRICT: reject a proposal whose REQUIRED
 *     namespaces contain ANY unsupported chain; when the required chains are all
 *     supported, approve only the SUPPORTED chains and DROP unsupported OPTIONAL
 *     chains (rather than approving them).
 *   - ON (developers) → permissive union of ALL requested chains, incl. unknown
 *     ones (e.g. a local devnet).
 *
 * These tests drive the real `approveSession` with the WC sign client, the
 * `@walletconnect/utils` namespace builder, and the store flag mocked, and
 * assert on which chains we hand to `signClient.approve` (or whether we reject).
 */
import { AccountType, AccountMetadata } from '@/types/wallet';
import { VOI_CHAIN_DATA, ALGORAND_MAINNET_CHAIN_DATA } from './chainFixtures';
import { SessionProposal } from '../types';

const VOI = VOI_CHAIN_DATA.chainId;
const ALGO = ALGORAND_MAINNET_CHAIN_DATA.chainId;
const UNSUPPORTED = 'eip155:1';
const BETANET = 'algorand:mFgazF-2uRS1tMiL9dsj01hJGySEmPN2';
const UNSUPPORTED_MESSAGE =
  "This dApp asked to connect on a network Voi Wallet doesn't support.";

// index.ts imports AsyncStorage at load time; use the library's official jest
// mock so the native module resolves under the test runtime.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

// Mock the sign client so getInstance()/getProvider() never load the real
// @walletconnect/universal-provider (native/network init).
const mockApprove = jest.fn(async () => ({ topic: 'session-topic' }));
const mockReject = jest.fn(async () => undefined);
const mockSessionGet = jest.fn(() => ({
  topic: 'session-topic',
  namespaces: {},
  peer: { metadata: { name: 'dApp' } },
}));
const mockSignClient = {
  approve: mockApprove,
  reject: mockReject,
  session: { get: mockSessionGet },
};
jest.mock('../client', () => ({
  WalletConnectClient: {
    getInstance: () => ({
      getProvider: () => ({ client: mockSignClient }),
    }),
  },
}));

// buildApprovedNamespaces echoes our supportedNamespaces so assertions target
// the chains WE selected (not the SDK's internal validation); getSdkError
// returns a recognizable object so we can check the rejection reason.
jest.mock('@walletconnect/utils', () => ({
  getSdkError: (key: string) => ({ code: 5100, message: key }),
  buildApprovedNamespaces: jest.fn(
    ({ supportedNamespaces }: { supportedNamespaces: unknown }) =>
      supportedNamespaces
  ),
}));

// The flag under test, flipped per-test.
let mockAllowUnsupportedNetworks = false;
jest.mock('@/store/experimentalStore', () => ({
  useExperimentalStore: {
    getState: () => ({
      allowUnsupportedNetworks: mockAllowUnsupportedNetworks,
    }),
  },
}));

// Heavy service deps index.ts imports at load time — stub so the module graph
// resolves without native modules. approveSession is called with explicit
// accounts here, so getSignableAccounts (MultiAccountWalletService) is unused.
jest.mock('@/services/wallet', () => ({
  MultiAccountWalletService: { getAllAccounts: jest.fn(async () => []) },
}));

jest.mock('@/services/walletconnect/v1', () => ({
  WalletConnectV1Connections: {
    getInstance: () => ({
      start: () => {},
      on: () => {},
      has: () => false,
      session: () => null,
      sessions: () => [],
    }),
  },
}));

import {
  WalletConnectService,
  WalletConnectUnsupportedChainError,
} from '../index';
import { arrivedByLink, clearLinkMarks, noteOsLink } from '../returnToDapp';

const account = (address: string): AccountMetadata =>
  ({
    id: address,
    address,
    type: AccountType.STANDARD,
    label: 'Test',
    color: '#000000',
  }) as unknown as AccountMetadata;

const proposalWith = (
  required?: string[],
  optional?: string[],
  requiredMethods: string[] = [],
  optionalMethods: string[] = []
): SessionProposal =>
  ({
    id: 1,
    pairingTopic: 'pairing-topic',
    proposer: {
      publicKey: 'proposer-pk',
      metadata: { name: 'dApp', description: '', url: '', icons: [] },
    },
    requiredNamespaces: required
      ? {
          algorand: { chains: required, methods: requiredMethods, events: [] },
        }
      : {},
    optionalNamespaces: optional
      ? {
          algorand: { chains: optional, methods: optionalMethods, events: [] },
        }
      : undefined,
    expiryTimestamp: 0,
  }) as SessionProposal;

// `mock.calls` is typed as an array of empty-arg tuples (the mock's declared
// implementations take no params), so cast before indexing the recorded call.
const approvedChains = (): string[] =>
  (mockApprove.mock.calls as any)[0][0].namespaces.algorand.chains;

describe('WalletConnectService.approveSession — config-gated chain policy', () => {
  let service: WalletConnectService;

  beforeEach(() => {
    // jest.config.js sets clearMocks:true (mock.calls reset before each test);
    // clear explicitly too so each assertion reads only its own test's calls.
    jest.clearAllMocks();
    mockAllowUnsupportedNetworks = false;
    jest.mocked(Keys.getSigningInfo).mockResolvedValue({
      canSign: true,
      signingAddress: 'AAAA',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    });
    service = WalletConnectService.getInstance();
  });

  describe('flag OFF (default, strict per-chain policy)', () => {
    it('REJECTS a proposal whose required chains include an unsupported chain', async () => {
      const approval = service.approveSession(
        proposalWith([VOI, UNSUPPORTED]),
        [account('AAAA')]
      );
      await expect(approval).rejects.toBeInstanceOf(
        WalletConnectUnsupportedChainError
      );
      await expect(approval).rejects.toThrow(UNSUPPORTED_MESSAGE);

      // The dApp gets a protocol-level rejection with the UNSUPPORTED_CHAINS
      // reason, and the session is NOT approved.
      expect(mockReject).toHaveBeenCalledTimes(1);
      expect((mockReject.mock.calls as any)[0][0].reason.message).toBe(
        'UNSUPPORTED_CHAINS'
      );
      expect(mockApprove).not.toHaveBeenCalled();
    });

    it('REJECTS when a non-algorand required namespace carries an unsupported chain', async () => {
      const proposal = {
        ...proposalWith([VOI]),
        requiredNamespaces: {
          algorand: { chains: [VOI], methods: [], events: [] },
          eip155: { chains: [UNSUPPORTED], methods: [], events: [] },
        },
      } as SessionProposal;

      await expect(
        service.approveSession(proposal, [account('AAAA')])
      ).rejects.toBeInstanceOf(WalletConnectUnsupportedChainError);
      expect(mockApprove).not.toHaveBeenCalled();
    });

    // Rejects the proposal as UNSUPPORTED_CHAINS and throws the unwrapped
    // error, never reaching the SDK approval or the account checks.
    const expectUnsupportedRefusal = async (approval: Promise<void>) => {
      const error = await approval.then(
        () => {
          throw new Error('approveSession resolved');
        },
        (thrown: unknown) => thrown
      );
      expect(error).toBeInstanceOf(WalletConnectUnsupportedChainError);
      expect((error as Error).message).toBe(UNSUPPORTED_MESSAGE);
      expect((error as Error).message).not.toMatch(
        /Session approval failed|Missing or invalid|No signable accounts/
      );
      expect(mockReject).toHaveBeenCalledTimes(1);
      expect((mockReject.mock.calls as any)[0][0]).toEqual({
        id: 1,
        reason: { code: 5100, message: 'UNSUPPORTED_CHAINS' },
      });
      expect(mockApprove).not.toHaveBeenCalled();
    };

    it('REJECTS a proposal naming only an unsupported optional chain, before the account checks', async () => {
      const rejected = jest.fn();
      service.on('session_rejected', rejected);
      try {
        await expectUnsupportedRefusal(
          service.approveSession(proposalWith(undefined, [BETANET]), [
            account('AAAA'),
          ])
        );
        expect(rejected).toHaveBeenCalledTimes(1);
      } finally {
        service.off('session_rejected', rejected);
      }
      expect(Keys.getSigningInfo).not.toHaveBeenCalled();
    });

    it('REJECTS a proposal requiring an unsupported chain with the unsupported-chain error', async () => {
      await expectUnsupportedRefusal(
        service.approveSession(proposalWith([BETANET], [VOI]), [
          account('AAAA'),
        ])
      );
      expect(Keys.getSigningInfo).not.toHaveBeenCalled();
    });

    it('REJECTS when the approved namespaces come out empty, without calling approve', async () => {
      const { buildApprovedNamespaces } = require('@walletconnect/utils');
      buildApprovedNamespaces.mockImplementationOnce(() => ({}));
      await expectUnsupportedRefusal(
        service.approveSession(proposalWith([VOI], [ALGO]), [account('AAAA')])
      );
      expect(buildApprovedNamespaces).toHaveBeenCalledTimes(1);
    });

    it('APPROVES a supported-only proposal, DROPPING unsupported OPTIONAL chains', async () => {
      await service.approveSession(proposalWith([VOI], [ALGO, UNSUPPORTED]), [
        account('AAAA'),
      ]);

      expect(mockReject).not.toHaveBeenCalled();
      expect(mockApprove).toHaveBeenCalledTimes(1);
      const chains = approvedChains();
      expect(new Set(chains)).toEqual(new Set([VOI, ALGO]));
      expect(chains).not.toContain(UNSUPPORTED);
    });

    it('shares only the reviewed chain when both chains pass at approval', async () => {
      const selected = { ...account('AAAA'), id: 'selected' };
      await service.approveSession(proposalWith([VOI], [ALGO]), [selected], {
        [selected.id]: [VOI],
      });

      expect(Keys.getSigningInfo).toHaveBeenCalledWith(
        'AAAA',
        'algorand-mainnet'
      );
      expect(mockApprove).toHaveBeenCalledWith(
        expect.objectContaining({
          namespaces: {
            algorand: expect.objectContaining({
              accounts: [`${VOI}:AAAA`],
              chains: [VOI],
            }),
          },
        })
      );
    });

    it('falls back to the default chains when no chains are requested', async () => {
      await service.approveSession(proposalWith(), [account('AAAA')]);
      expect(mockReject).not.toHaveBeenCalled();
      expect(new Set(approvedChains())).toEqual(new Set([VOI, ALGO]));
    });
  });

  describe('flag ON (developer, permissive union)', () => {
    beforeEach(() => {
      mockAllowUnsupportedNetworks = true;
    });

    it('APPROVES a proposal whose required chains include an unsupported chain', async () => {
      await service.approveSession(proposalWith([VOI, UNSUPPORTED]), [
        account('AAAA'),
      ]);

      expect(mockReject).not.toHaveBeenCalled();
      expect(mockApprove).toHaveBeenCalledTimes(1);
      const chains = approvedChains();
      expect(chains).toContain(UNSUPPORTED);
      expect(chains).toContain(VOI);
    });

    it('does not refuse up front when only unsupported chains are named', async () => {
      await service.approveSession(proposalWith(undefined, [BETANET]), [
        account('AAAA'),
      ]);
      expect(mockReject).not.toHaveBeenCalled();
      expect(mockApprove).toHaveBeenCalledTimes(1);
      expect(approvedChains()).toEqual([BETANET]);
    });

    it('unions unsupported OPTIONAL chains too', async () => {
      await service.approveSession(proposalWith([VOI], [UNSUPPORTED]), [
        account('AAAA'),
      ]);
      const chains = approvedChains();
      expect(chains).toContain(UNSUPPORTED);
      expect(chains).toContain(VOI);
    });
  });
});

describe('proposal signing authority', () => {
  beforeEach(() => {
    mockAllowUnsupportedNetworks = false;
    jest.mocked(Keys.getSigningInfo).mockReset();
  });
  const rekeyed = {
    ...account('RK'),
    type: AccountType.REKEYED,
    canSign: false,
  } as AccountMetadata;
  it.each([
    [false, false],
    [true, false],
    [false, true],
  ])(
    'strict answer overrides persisted canSign=%s, fallback=%s',
    async (canSign, fallback) => {
      jest
        .mocked(Keys.getSigningInfo)
        .mockImplementation(async (_, network) => ({
          signingAddress: 'RK',
          isRekeyed: true,
          scheme: 'ed25519' as const,
          canSign: network === 'voi-mainnet',
        }));
      const selected = [{ ...rekeyed, canSign } as AccountMetadata];
      jest
        .mocked(MultiAccountWalletService.getAllAccounts)
        .mockResolvedValue(selected);
      await WalletConnectService.getInstance().approveSession(
        proposalWith([VOI], [ALGO]),
        fallback ? undefined : selected
      );
      expect(Keys.getSigningInfo).toHaveBeenCalledWith('RK', 'voi-mainnet');
      expect(Keys.getSigningInfo).toHaveBeenCalledWith(
        'RK',
        'algorand-mainnet'
      );
      expect(
        (mockApprove.mock.calls as any)[0][0].namespaces.algorand.accounts
      ).toEqual([`${VOI}:RK`]);
    }
  );
  it('excludes and records probe errors; rejects an empty required chain before SDK approval', async () => {
    jest.mocked(Keys.getSigningInfo).mockRejectedValue(new Error('offline'));
    jest.mocked(Keys.getSigningInfo).mockImplementation(async (_, network) => {
      if (network === 'algorand-mainnet') throw new Error('offline');
      return {
        signingAddress: 'RK',
        isRekeyed: true,
        canSign: true,
        scheme: 'ed25519' as const,
      };
    });
    expect(await resolveProposalEligibility([rekeyed], [VOI, ALGO])).toEqual([
      {
        account: rekeyed,
        eligibleChains: [VOI],
        errorChains: [ALGO],
        postQuantumChains: [],
      },
    ]);
    await WalletConnectService.getInstance().approveSession(
      proposalWith([VOI], [ALGO]),
      [rekeyed]
    );
    expect(
      (mockApprove.mock.calls as any)[0][0].namespaces.algorand.accounts
    ).toEqual([`${VOI}:RK`]);
    mockApprove.mockClear();
    await expect(
      WalletConnectService.getInstance().approveSession(proposalWith([ALGO]), [
        rekeyed,
      ])
    ).rejects.toThrow('No signable accounts available for required chain');
    expect(mockApprove).not.toHaveBeenCalled();
  });
  it('includes STANDARD but excludes REKEYED on unknown chains in permissive mode', async () => {
    mockAllowUnsupportedNetworks = true;
    await WalletConnectService.getInstance().approveSession(
      proposalWith([UNSUPPORTED]),
      [rekeyed, account('STD')]
    );
    expect(
      (mockApprove.mock.calls as any)[0][0].namespaces.algorand.accounts
    ).toEqual([`${UNSUPPORTED}:STD`]);
    expect(Keys.getSigningInfo).not.toHaveBeenCalled();
  });
});

it('approves only covered Voi using the real SDK namespace builder', async () => {
  jest.mocked(Keys.getSigningInfo).mockImplementation(async (_, network) => ({
    canSign: network === 'voi-mainnet',
    signingAddress: 'RK',
    isRekeyed: true,
    scheme: 'ed25519' as const,
  }));
  const { buildApprovedNamespaces } = require('@walletconnect/utils');
  buildApprovedNamespaces.mockImplementationOnce(
    jest.requireActual('@walletconnect/utils').buildApprovedNamespaces
  );
  await WalletConnectService.getInstance().approveSession(
    proposalWith([VOI], [ALGO]),
    [account('RK')]
  );
  expect(approvedChains()).toEqual([VOI]);
  expect(
    (mockApprove.mock.calls as any)[0][0].namespaces.algorand.accounts
  ).toEqual([`${VOI}:RK`]);
});

// The SDK's builder drops repeats itself only when the dApp names optional
// namespaces.
it('shares an address once when the wallet holds two entries for it', async () => {
  jest.mocked(Keys.getSigningInfo).mockResolvedValue({
    canSign: true,
    signingAddress: 'AAAA',
    isRekeyed: false,
    scheme: 'ed25519' as const,
  });
  const { buildApprovedNamespaces } = require('@walletconnect/utils');
  buildApprovedNamespaces.mockImplementationOnce(
    jest.requireActual('@walletconnect/utils').buildApprovedNamespaces
  );
  await WalletConnectService.getInstance().approveSession(proposalWith([VOI]), [
    { ...account('AAAA'), id: 'first' },
    { ...account('AAAA'), id: 'second' },
    account('BBBB'),
  ]);
  expect(
    (mockApprove.mock.calls as any)[0][0].namespaces.algorand.accounts
  ).toEqual([`${VOI}:AAAA`, `${VOI}:BBBB`]);
});

// A proposal may key a required namespace by CAIP-2 chain (no `chains` array);
// the SDK builder normalizes that key into namespace `algorand` with
// `chains: [key]`. The chain policy, the probes and the required-chain check
// read the same chain. Driven through the REAL SDK namespace builder.
describe('chain-keyed required namespace (real SDK namespace builder)', () => {
  const UNKNOWN_ALGORAND = 'algorand:unknown-genesis-hash-not-supported';
  const keyedProposal = (chain: string): SessionProposal =>
    ({
      ...proposalWith(),
      requiredNamespaces: {
        [chain]: { methods: ['algo_signTxn'], events: [] },
      },
    }) as unknown as SessionProposal;
  const signsOn = (networks: string[]) =>
    jest.mocked(Keys.getSigningInfo).mockImplementation(async (_, network) => ({
      canSign: networks.includes(network as string),
      signingAddress: 'RK',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    }));

  beforeEach(() => {
    jest.clearAllMocks();
    mockAllowUnsupportedNetworks = false;
    const { buildApprovedNamespaces } = require('@walletconnect/utils');
    buildApprovedNamespaces.mockImplementationOnce(
      jest.requireActual('@walletconnect/utils').buildApprovedNamespaces
    );
  });

  it.each([
    ['only on Voi', ['voi-mainnet']],
    ['on Voi and Algorand', ['voi-mainnet', 'algorand-mainnet']],
  ])(
    'approves exactly the keyed Voi chain for an account that signs %s',
    async (_label, networks) => {
      signsOn(networks);
      await WalletConnectService.getInstance().approveSession(
        keyedProposal(VOI),
        [account('RK')]
      );
      const { buildApprovedNamespaces } = require('@walletconnect/utils');
      expect(
        buildApprovedNamespaces.mock.calls[0][0].supportedNamespaces.algorand
          .chains
      ).toEqual([VOI]);
      expect(Keys.getSigningInfo).not.toHaveBeenCalledWith(
        'RK',
        'algorand-mainnet'
      );
      expect((mockApprove.mock.calls as any)[0][0].namespaces).toEqual({
        algorand: {
          chains: [VOI],
          methods: ['algo_signTxn'],
          events: [],
          accounts: [`${VOI}:RK`],
        },
      });
    }
  );

  it('rejects a keyed Voi chain no selected account can sign on', async () => {
    signsOn(['algorand-mainnet']);
    await expect(
      WalletConnectService.getInstance().approveSession(keyedProposal(VOI), [
        account('RK'),
      ])
    ).rejects.toThrow('No signable accounts available for required chain');
    expect(mockApprove).not.toHaveBeenCalled();
  });

  it('strict mode rejects a required unknown algorand chain key as unsupported', async () => {
    signsOn(['voi-mainnet', 'algorand-mainnet']);
    await expect(
      WalletConnectService.getInstance().approveSession(
        keyedProposal(UNKNOWN_ALGORAND),
        [account('RK')]
      )
    ).rejects.toBeInstanceOf(WalletConnectUnsupportedChainError);
    expect((mockReject.mock.calls as any)[0][0].reason.message).toBe(
      'UNSUPPORTED_CHAINS'
    );
    expect(mockApprove).not.toHaveBeenCalled();
  });
});

// TASK-583: the session advertises only the methods a request is served for
// (algo_signTxn), plus any ALGORAND_METHODS entry the dApp REQUIRES (dropping a
// required method would make the SDK builder throw and the dApp fail to
// connect). Driven through the REAL SDK namespace builder.
describe('advertised methods (real SDK namespace builder)', () => {
  const approvedMethods = (): string[] =>
    (mockApprove.mock.calls as any)[0][0].namespaces.algorand.methods;

  beforeEach(() => {
    jest.clearAllMocks();
    mockAllowUnsupportedNetworks = false;
    jest.mocked(Keys.getSigningInfo).mockResolvedValue({
      canSign: true,
      signingAddress: 'AAAA',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    });
    const { buildApprovedNamespaces } = require('@walletconnect/utils');
    buildApprovedNamespaces.mockImplementationOnce(
      jest.requireActual('@walletconnect/utils').buildApprovedNamespaces
    );
  });

  it('does not advertise unhandled OPTIONAL methods', async () => {
    await WalletConnectService.getInstance().approveSession(
      proposalWith(
        [VOI],
        [ALGO],
        ['algo_signTxn'],
        ['algo_signTxn', 'algo_signData', 'algo_signAndPostTxn']
      ),
      [account('AAAA')]
    );
    expect(approvedMethods()).toEqual(['algo_signTxn']);
  });

  it('still connects a dApp that REQUIRES an unhandled ALGORAND_METHODS entry', async () => {
    await WalletConnectService.getInstance().approveSession(
      proposalWith([VOI], undefined, ['algo_signTxn', 'algo_signData']),
      [account('AAAA')]
    );
    expect(mockApprove).toHaveBeenCalledTimes(1);
    expect(approvedMethods()).toContain('algo_signData');
  });

  // With no namespaces at all the SDK builder returns our supported namespaces
  // verbatim, so this is where the advertised list reaches the dApp unfiltered.
  it('advertises exactly algo_signTxn when the proposal lists no methods', async () => {
    await WalletConnectService.getInstance().approveSession(proposalWith(), [
      account('AAAA'),
    ]);
    expect(approvedMethods()).toEqual(['algo_signTxn']);
  });
});

it('DEFECT rejectProposal preserves the coordinator code and message', async () => {
  const reason = { code: -32000, message: 'Request expired.' };
  const service = WalletConnectService.getInstance();
  const emit = jest.spyOn(service, 'emit');
  await service.rejectProposal(518, reason);
  expect(mockReject).toHaveBeenCalledWith({ id: 518, reason });
  expect(emit).not.toHaveBeenCalledWith('session_rejected', expect.anything());
  emit.mockRestore();
});

it('REGRESSION rejectProposal redacts failures and rethrows a session rejection error', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockReject.mockRejectedValueOnce(new Error('relay unavailable'));
  await expect(
    WalletConnectService.getInstance().rejectProposal(518, {
      code: -32000,
      message: 'Request expired.',
    })
  ).rejects.toThrow('Session rejection failed: relay unavailable');
  expect(log).toHaveBeenCalledWith(
    'Failed to reject session:',
    'relay unavailable'
  );
  log.mockRestore();
});

describe('return-to-dApp link marks', () => {
  const sessionRef = {
    version: 2 as const,
    kind: 'request' as const,
    topic: 'session-topic',
    id: 1,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    clearLinkMarks();
    mockAllowUnsupportedNetworks = false;
    jest.mocked(Keys.getSigningInfo).mockResolvedValue({
      canSign: true,
      signingAddress: 'AAAA',
      isRekeyed: false,
      scheme: 'ed25519' as const,
    });
  });
  afterAll(() => clearLinkMarks());

  // Link marks are per request: a session approved on a pairing that came by
  // link is not marked, so its later requests (which may arrive over the
  // relay with the wallet opened from the launcher) offer no return.
  it('approving a proposal whose pairing came by OS link marks nothing for the new session', async () => {
    noteOsLink('wc:pairing-topic@2?relay-protocol=irn&symKey=00');
    await WalletConnectService.getInstance().approveSession(
      proposalWith([VOI]),
      [account('AAAA')]
    );
    expect(mockApprove).toHaveBeenCalledTimes(1);
    expect(arrivedByLink(sessionRef)).toBe(false);
    expect(arrivedByLink({ ...sessionRef, id: 2 })).toBe(false);
  });

  it('approving a proposal from an unmarked pairing marks nothing', async () => {
    await WalletConnectService.getInstance().approveSession(
      proposalWith([VOI]),
      [account('AAAA')]
    );
    expect(mockApprove).toHaveBeenCalledTimes(1);
    expect(arrivedByLink(sessionRef)).toBe(false);
  });
});
