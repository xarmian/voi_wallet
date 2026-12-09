/**
 * WalletConnect offers the networks the person can use: a hidden test network
 * is never offered to a dApp, and is once "Show test networks" is on. Chains
 * the wallet can identify stay identifiable either way.
 */
import { setTestNetworksShownResolver } from '@/services/network/config';
import {
  areAllRequiredChainsSupported,
  detectRequestedChains,
  getChainIdByGenesisHash,
  getNetworkNameByChainId,
  getProposalChains,
} from '../utils';
import { DEFAULT_NAMESPACES, supportedChainIds } from '../config';
import { VOI_CHAIN_DATA, ALGORAND_MAINNET_CHAIN_DATA } from './chainFixtures';
import type { SessionProposal } from '../types';

const VOI = VOI_CHAIN_DATA.chainId;
const ALGO = ALGORAND_MAINNET_CHAIN_DATA.chainId;
const TESTNET = 'algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe';
const TESTNET_GENESIS = 'SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=';

const proposal = (
  required: string[],
  optional: string[] = []
): SessionProposal =>
  ({
    id: 1,
    requiredNamespaces: required.length
      ? { algorand: { chains: required, methods: [], events: [] } }
      : {},
    optionalNamespaces: optional.length
      ? { algorand: { chains: optional, methods: [], events: [] } }
      : {},
  }) as unknown as SessionProposal;

afterEach(() => setTestNetworksShownResolver(() => false));

describe('test networks hidden', () => {
  it('offers the mainnets only', () => {
    expect(supportedChainIds()).toEqual([VOI, ALGO]);
    expect(DEFAULT_NAMESPACES.algorand.chains).toEqual([VOI, ALGO]);
    // A proposal naming no chain is offered the supported ones.
    expect(getProposalChains(proposal([]), false)).toEqual([VOI, ALGO]);
    expect(detectRequestedChains(proposal([VOI], [ALGO, TESTNET]))).toEqual([
      VOI,
      ALGO,
    ]);
    expect(areAllRequiredChainsSupported(proposal([VOI, TESTNET]))).toBe(false);
    // A proposal naming only the hidden test chain is offered nothing.
    expect(getProposalChains(proposal([], [TESTNET]), false)).toEqual([]);
  });

  it('still names the test chain', () => {
    expect(getNetworkNameByChainId(TESTNET)).toBe('Algorand Testnet');
    expect(getChainIdByGenesisHash(TESTNET_GENESIS)).toBe(TESTNET);
  });
});

describe('test networks shown', () => {
  beforeEach(() => setTestNetworksShownResolver(() => true));

  it('offers the test network too', () => {
    expect(supportedChainIds()).toEqual([VOI, ALGO, TESTNET]);
    expect(DEFAULT_NAMESPACES.algorand.chains).toEqual([VOI, ALGO, TESTNET]);
    expect(getProposalChains(proposal([]), false)).toEqual([
      VOI,
      ALGO,
      TESTNET,
    ]);
    expect(detectRequestedChains(proposal([VOI], [ALGO, TESTNET]))).toEqual([
      VOI,
      ALGO,
      TESTNET,
    ]);
    expect(areAllRequiredChainsSupported(proposal([VOI, TESTNET]))).toBe(true);
  });
});
