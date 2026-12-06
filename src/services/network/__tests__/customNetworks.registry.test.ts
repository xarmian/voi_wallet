/**
 * Custom networks join the registry the person can switch to, and nothing
 * else: they are never offered to dApps, never named by an ARC-0090 alias or
 * scheme, have no capabilities and no explorer, and can't take a built-in
 * chain's identity.
 */
import { Buffer } from 'buffer';
import {
  NETWORK_REGISTRY,
  allNetworks,
  chainIdFor,
  customNetworkId,
  findNetworkConfig,
  getAvailableNetworks,
  getNetworkConfig,
  getSelectableNetworks,
  hasExplorer,
  isFeatureAvailable,
  isNetworkAvailable,
  networkByAlias,
  networkByChainId,
  networkByGenesisHashHex,
  setCustomNetworks,
} from '../config';
import { supportedChainIds } from '@/services/walletconnect/config';
import { NetworkService } from '..';
import { NetworkId, type NetworkFeatures } from '@/types/network';
import {
  customConfig,
  otherCustomConfig,
} from '@/__tests__/fixtures/customNetwork';

afterEach(() => setCustomNetworks([]));

describe('an installed custom network', () => {
  const cfg = customConfig();
  beforeEach(() => setCustomNetworks([cfg]));

  it('is found by id, marked unverified, with no capabilities, explorer or token image', () => {
    const found = getNetworkConfig(cfg.id);
    expect(found.kind).toBe('custom');
    expect(found.capabilities).toEqual({});
    expect(found.name).toBe('Fixture (Unverified)');
    expect(found.name.endsWith(' (Unverified)')).toBe(true);
    expect(found.shortName).toBe('Fixture');
    expect(Object.values(found.explorer)).toEqual(['', '', '', '', '']);
    expect(found.nativeTokenImage).toBeUndefined();
    expect(found.algod.token).toBe('');
    expect(found.indexer.token).toBe('');
    expect(findNetworkConfig(cfg.id)).toBe(found);
    expect(allNetworks().map((n) => n.id)).toEqual([
      ...NETWORK_REGISTRY.map((n) => n.id),
      cfg.id,
    ]);
  });

  it('is available and selectable, but not among the networks cross-network features read', () => {
    expect(isNetworkAvailable(cfg.id)).toBe(true);
    expect(getAvailableNetworks()).not.toContain(cfg.id);
    expect(getSelectableNetworks()).toContain(cfg.id);
  });

  it('has no chain id, alias or scheme route in, but its genesis hash resolves', () => {
    expect(networkByChainId(chainIdFor(cfg))).toBeUndefined();
    expect(networkByAlias(cfg.genesisId)).toBeUndefined();
    expect(networkByAlias(cfg.id)).toBeUndefined();
    expect(
      networkByGenesisHashHex(
        Buffer.from(cfg.genesisHash, 'base64').toString('hex')
      )?.id
    ).toBe(cfg.id);
  });

  it('is never offered to dApps', () => {
    expect(supportedChainIds()).not.toContain(chainIdFor(cfg));
  });

  it('has no explorer and no features', () => {
    expect(hasExplorer(cfg.id)).toBe(false);
    expect(hasExplorer(NetworkId.VOI_MAINNET)).toBe(true);
    const features: (keyof NetworkFeatures)[] = [
      'mimir',
      'envoi',
      'arc200',
      'arc72',
      'pricing',
      'swap',
    ];
    for (const feature of features)
      expect(isFeatureAvailable(cfg.id, feature)).toBe(false);
  });
});

describe('setCustomNetworks refuses', () => {
  const voiHash = NETWORK_REGISTRY[0].genesisHash;

  it.each(NETWORK_REGISTRY.map((n) => [n.id, n.genesisHash]))(
    'the genesis hash of %s',
    (_id, genesisHash) => {
      expect(() =>
        setCustomNetworks([customConfig({ genesisHash })])
      ).toThrow();
    }
  );

  it('a duplicate custom hash', () => {
    expect(() =>
      setCustomNetworks([customConfig(), customConfig({ name: 'Twin' })])
    ).toThrow();
  });

  it("a hash sharing Voi's first 24 bytes (a chain id collision)", () => {
    const bytes = Buffer.from(voiHash, 'base64');
    bytes[31] ^= 0xff;
    expect(() =>
      setCustomNetworks([
        customConfig({ genesisHash: bytes.toString('base64') }),
      ])
    ).toThrow();
  });

  it.each([
    ['an http URL', 'http://algod.fixture.example'],
    ['a URL with credentials', 'https://user:pass@algod.fixture.example'],
    ['a URL with a query', 'https://algod.fixture.example?token=abc'],
  ])('%s', (_name, algodUrl) => {
    expect(() => setCustomNetworks([customConfig({ algodUrl })])).toThrow();
    expect(() =>
      setCustomNetworks([customConfig({ indexerUrl: algodUrl })])
    ).toThrow();
  });

  it('a 31-byte or non-canonical hash', () => {
    const short = Buffer.alloc(31, 7).toString('base64');
    expect(() =>
      setCustomNetworks([customConfig({ genesisHash: short })])
    ).toThrow();
    // 'B' in the last data position leaves non-zero padding bits: it decodes
    // to 32 bytes but does not re-encode to itself.
    const canonical = Buffer.alloc(32, 7).toString('base64');
    const nonCanonical = canonical.slice(0, 42) + 'B=';
    expect(Buffer.from(nonCanonical, 'base64')).toHaveLength(32);
    expect(Buffer.from(nonCanonical, 'base64').toString('base64')).not.toBe(
      nonCanonical
    );
    expect(() =>
      setCustomNetworks([
        customConfig({
          genesisHash: nonCanonical,
          id: customNetworkId(canonical),
        }),
      ])
    ).toThrow();
  });

  it('an id not derived from the hash', () => {
    expect(() =>
      setCustomNetworks([customConfig({ id: 'custom-0000000000000000' })])
    ).toThrow();
  });

  it.each(['voi', 'ALGORAND'])('the name %s', (name) => {
    expect(() => setCustomNetworks([customConfig({ name })])).toThrow();
  });

  it('a sixth entry', () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => otherCustomConfig(n + 10));
    expect(() => setCustomNetworks(six.slice(0, 5))).not.toThrow();
    expect(() => setCustomNetworks(six)).toThrow();
  });

  it('and a refused list leaves the installed one in place', () => {
    const cfg = customConfig();
    setCustomNetworks([cfg]);
    expect(() =>
      setCustomNetworks([customConfig({ genesisHash: voiHash })])
    ).toThrow();
    expect(findNetworkConfig(cfg.id)).toBe(cfg);
  });
});

describe('cached NetworkService instances', () => {
  it('a custom network instance is replaced on edit and dropped on delete; built-ins are untouched', () => {
    const cfg = customConfig();
    setCustomNetworks([cfg]);
    const voi = NetworkService.getInstance(NetworkId.VOI_MAINNET);
    const first = NetworkService.getInstance(cfg.id);
    expect(NetworkService.getInstance(cfg.id)).toBe(first);

    setCustomNetworks([customConfig({ name: 'Renamed' })]);
    const second = NetworkService.getInstance(cfg.id);
    expect(second).not.toBe(first);
    expect(second.getCurrentNetwork().shortName).toBe('Renamed');

    setCustomNetworks([]);
    expect(
      (
        NetworkService as unknown as { instances: Map<string, unknown> }
      ).instances.has(cfg.id)
    ).toBe(false);
    expect(NetworkService.getInstance(NetworkId.VOI_MAINNET)).toBe(voi);
  });
});
