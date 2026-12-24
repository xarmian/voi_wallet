import {
  buildCustomNetworkConfig,
  customNetworkId,
  setCustomNetworks,
} from '@/services/network/config';
import type { SwapToken } from '@/services/swap/types';
import { NetworkId } from '@/types/network';
import { getTokenImageSource } from '../tokenImages';

const LOGO = 'https://example.com/logo.png';
const HASH = 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=';
const CUSTOM = customNetworkId(HASH);

const token = (id: number, logoUrl?: unknown) =>
  ({ id, symbol: 'TOK', name: 'Token', decimals: 6, logoUrl }) as SwapToken;

beforeAll(() =>
  setCustomNetworks([
    buildCustomNetworkConfig({
      id: CUSTOM,
      name: 'Local',
      nativeToken: 'LOC',
      genesisId: 'local-v1',
      genesisHash: HASH,
      algodUrl: 'https://algod.example.com',
      indexerUrl: 'https://indexer.example.com',
    }),
  ])
);
afterAll(() => setCustomNetworks([]));

describe.each([
  [
    'Voi',
    NetworkId.VOI_MAINNET,
    require('../../../assets/voi-token.png') as unknown,
  ],
  [
    'Algorand',
    NetworkId.ALGORAND_MAINNET,
    require('../../../assets/algo-token.png') as unknown,
  ],
])('the native token on %s', (_, network, bundled) => {
  it.each([
    ['with a logoUrl', LOGO],
    ['without a logoUrl', undefined],
  ])('gives the bundled image %s', (__, logoUrl) => {
    expect(getTokenImageSource(token(0, logoUrl), network)).toEqual({
      type: 'local',
      source: bundled,
    });
  });
});

describe('the native token on a network without a bundled image', () => {
  it('gives its logoUrl', () => {
    expect(getTokenImageSource(token(0, LOGO), CUSTOM)).toEqual({
      type: 'uri',
      uri: LOGO,
    });
  });

  it('gives null without a logoUrl', () => {
    expect(getTokenImageSource(token(0), CUSTOM)).toBeNull();
  });
});

describe('any other token', () => {
  it('gives its logoUrl', () => {
    expect(getTokenImageSource(token(7, LOGO), NetworkId.VOI_MAINNET)).toEqual({
      type: 'uri',
      uri: LOGO,
    });
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['blank', '  '],
  ])('gives null when its logoUrl is %s', (_, logoUrl) => {
    expect(
      getTokenImageSource(token(7, logoUrl), NetworkId.VOI_MAINNET)
    ).toBeNull();
  });
});
