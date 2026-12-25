import {
  chainIdFor,
  getNetworkConfig,
  NETWORK_REGISTRY,
} from '@/services/network/config';
import { NetworkId } from '@/types/network';
import {
  readV1ChainId,
  resolveV1Chain,
  v1PeerMeta,
  v1ProposalChains,
  v1SessionChainId,
} from '../config';
import { parseSessionRequest } from '../protocol';
import type { WalletConnectV1SessionRequest } from '../types';

const VOI = chainIdFor(getNetworkConfig(NetworkId.VOI_MAINNET));
const ALGORAND = chainIdFor(getNetworkConfig(NetworkId.ALGORAND_MAINNET));
const offered = (requested: unknown) =>
  v1ProposalChains(requested).map(({ chainId }) => chainId);

describe('resolveV1Chain', () => {
  it.each([
    [5656393, NetworkId.VOI_MAINNET],
    [416001, NetworkId.ALGORAND_MAINNET],
    [4160, NetworkId.ALGORAND_MAINNET],
  ])('%s is %s', (id, networkId) => {
    expect(resolveV1Chain(id)?.networkId).toBe(networkId);
  });

  it.each([416002, 416003, 1])('%s is no network', (id) => {
    expect(resolveV1Chain(id)).toBeNull();
  });
});

describe('the networks a session request is offered', () => {
  it.each([
    ['416001', 416001, [ALGORAND]],
    ['5656393', 5656393, [VOI]],
    ['4160', 4160, [VOI, ALGORAND]],
    ['a missing id', undefined, [VOI, ALGORAND]],
    ['null', null, [VOI, ALGORAND]],
    ['0', 0, [VOI, ALGORAND]],
  ])('%s', (_name, requested, chains) => {
    expect(offered(requested)).toEqual(chains);
  });

  it.each([
    ['an unknown id', 1],
    ['Algorand testnet', 416002],
    ["the string '4160'", '4160'],
    ["the string '5656393'", '5656393'],
    ['an empty string', ''],
    ['a fraction', 4160.5],
    ['NaN', NaN],
    ['a negative number', -4160],
    ['infinity', Infinity],
    ['false', false],
    ['an array', [4160]],
  ])('%s is offered nothing', (_name, requested) => {
    expect(offered(requested)).toEqual([]);
  });

  it('is only networks that declare a v1 chain id', () => {
    expect(v1ProposalChains(4160).map(({ networkId }) => networkId)).toEqual(
      NETWORK_REGISTRY.filter((cfg) => cfg.walletConnectV1ChainIds).map(
        (cfg) => cfg.id
      )
    );
  });
});

describe('the chain id read from a session request', () => {
  const parsed = (params: object) =>
    parseSessionRequest({
      id: 1,
      jsonrpc: '2.0',
      method: 'wc_sessionRequest',
      params: [{ peerId: 'peer', peerMeta: {}, ...params }],
    } as unknown as WalletConnectV1SessionRequest).chainId;

  it.each([{}, { chainId: null }, { chainId: 0 }, { chainId: 4160 }])(
    '%j states no network',
    (params) => {
      expect(parsed(params)).toBe(4160);
    }
  );

  it('keeps a number as it is', () => {
    expect(parsed({ chainId: 5656393 })).toBe(5656393);
    expect(parsed({ chainId: 7 })).toBe(7);
  });

  it.each(['4160', '416001', '', true, {}, [4160]])(
    '%j is a number no network has',
    (chainId) => {
      const read = parsed({ chainId });
      expect(typeof read).toBe('number');
      expect(offered(read)).toEqual([]);
      // Also after a JSON round trip, which turns NaN into null.
      expect(offered(JSON.parse(JSON.stringify(read)))).toEqual([]);
    }
  );
});

describe('the chain id a session is stored and answered with', () => {
  it.each([
    [4160, VOI, 5656393],
    [4160, ALGORAND, 4160],
    [416001, ALGORAND, 416001],
    [5656393, VOI, 5656393],
  ])('%s on %s is %s', (requested, picked, expected) => {
    expect(v1SessionChainId(requested, picked)).toBe(expected);
  });

  it.each([
    [416001, VOI],
    [5656393, ALGORAND],
    [1, ALGORAND],
    [4160, 'algorand:unknown'],
    [readV1ChainId('4160'), ALGORAND],
  ])('%s on %s is refused', (requested, picked) => {
    expect(v1SessionChainId(requested, picked)).toBeNull();
  });
});

it("answers with the wallet's own name only for Voi's own chain id", () => {
  expect(v1PeerMeta(5656393).name).toBe('Voi Wallet');
  expect(v1PeerMeta(4160).name).toBe('Pera Wallet');
  expect(v1PeerMeta(416001).name).toBe('Pera Wallet');
});
