import { NetworkId } from '@/types/network';
import { chooseSendOption } from '../sendOptionSelection';

const voi = { networkId: NetworkId.VOI_MAINNET, assetId: 302190 };
const algo = { networkId: NetworkId.ALGORAND_MAINNET, assetId: 31566704 };
const voiNative = { networkId: NetworkId.VOI_MAINNET, assetId: 0 };
const algoNative = { networkId: NetworkId.ALGORAND_MAINNET, assetId: 0 };
const otherAlgo = { ...algo, assetId: 7 };
const defaults = {
  options: [voi, algo],
  defaultNetwork: NetworkId.VOI_MAINNET,
};

type Input = Parameters<typeof chooseSendOption>[0];
const cases: {
  name: string;
  input: Partial<Input>;
  expected: Input['userPick'];
}[] = [
  {
    name: '1: preserves a manual pick across networks',
    input: {
      routeNetworkId: NetworkId.VOI_MAINNET,
      initialAssetId: voi.assetId,
      userPick: algo,
    },
    expected: algo,
  },
  {
    name: '2: never replaces a missing manual pick with the requested asset',
    input: { userPick: otherAlgo, initialAssetId: voi.assetId },
    expected: null,
  },
  {
    name: '2: never replaces a missing manual pick with the native token',
    input: { options: [voiNative, algoNative], userPick: voi },
    expected: null,
  },
  {
    name: '2: never replaces a missing manual pick with the route native token',
    input: {
      options: [voiNative],
      routeNetworkId: NetworkId.VOI_MAINNET,
      userPick: voi,
    },
    expected: null,
  },
  {
    name: '3: selects the exact route network and asset',
    input: {
      routeNetworkId: NetworkId.ALGORAND_MAINNET,
      initialAssetId: algo.assetId,
    },
    expected: algo,
  },
  {
    name: '3: refuses another token on the same route network',
    input: {
      options: [otherAlgo, voi],
      routeNetworkId: NetworkId.ALGORAND_MAINNET,
      initialAssetId: algo.assetId,
    },
    expected: null,
  },
  {
    name: '3: refuses the same id on another network',
    input: {
      options: [voi],
      routeNetworkId: NetworkId.ALGORAND_MAINNET,
      initialAssetId: voi.assetId,
    },
    expected: null,
  },
  {
    name: '3: treats explicit zero as the native asset',
    input: {
      options: [voiNative, algoNative],
      routeNetworkId: NetworkId.ALGORAND_MAINNET,
      initialAssetId: 0,
    },
    expected: algoNative,
  },
  {
    name: '4: selects the route native token',
    input: {
      options: [voiNative, algoNative],
      routeNetworkId: NetworkId.ALGORAND_MAINNET,
    },
    expected: algoNative,
  },
  {
    name: '4: refuses when the route native balance is missing',
    input: {
      options: [voiNative, algo],
      routeNetworkId: NetworkId.ALGORAND_MAINNET,
    },
    expected: null,
  },
  {
    name: '5: prefers the current network exact asset',
    input: { options: [algo, voi], initialAssetId: voi.assetId },
    expected: voi,
  },
  {
    name: '5: prefers the network holding the requested asset when the route names none',
    input: {
      options: [voi, algo],
      initialAssetId: 31566704,
      defaultNetwork: NetworkId.ALGORAND_MAINNET,
    },
    expected: algo,
  },
  {
    name: '5: falls back to the first option without a network',
    input: { options: [algo], initialAssetId: voi.assetId },
    expected: algo,
  },
  {
    name: '6: prefers the current native token',
    input: { options: [algoNative, voiNative] },
    expected: voiNative,
  },
  {
    name: '6: falls back to the first option without a native balance',
    input: {},
    expected: voi,
  },
  {
    name: '7: returns null for empty options',
    input: { options: [] },
    expected: null,
  },
  {
    name: '7: returns null when even the manual pick is gone',
    input: {
      options: [],
      userPick: voi,
      routeNetworkId: NetworkId.VOI_MAINNET,
      initialAssetId: voi.assetId,
    },
    expected: null,
  },
];

it.each(cases)('$name', ({ input, expected }) => {
  expect(chooseSendOption({ ...defaults, ...input })).toEqual(expected);
});
