import { NetworkId } from '@/types/network';
import {
  NETWORK_REGISTRY,
  DEFAULT_NETWORK_ID,
  validateRegistry,
  chainIdFor,
  networkByAlias,
  networkByChainId,
  networkByGenesisHashHex,
  explorerUrl,
} from '../config';
import { Buffer } from 'buffer';

describe('network registry', () => {
  it('validates the built-in registry and derives the default from its order', () => {
    expect(() => validateRegistry()).not.toThrow();
    expect(DEFAULT_NETWORK_ID).toBe(NETWORK_REGISTRY[0].id);
    expect(NETWORK_REGISTRY.map(chainIdFor)).toEqual([
      'algorand:r20fSQI8gWe_kFZziNonSPCXLwcQmH_n',
      'algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73k',
      'algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe',
    ]);
  });

  it('rejects a URI scheme claimed by two networks', () => {
    const [first, second] = NETWORK_REGISTRY;
    expect(() =>
      validateRegistry([first, { ...second, uriSchemes: first.uriSchemes }])
    ).toThrow('Duplicate URI scheme');
  });

  it.each(['id', 'genesisHash'] as const)('rejects duplicate %s', (field) => {
    const [first, second] = NETWORK_REGISTRY;
    expect(() =>
      validateRegistry([first, { ...second, [field]: first[field] }])
    ).toThrow('Duplicate network identity');
  });

  it('rejects colliding derived chain ids even with distinct full hashes', () => {
    const [first, second] = NETWORK_REGISTRY;
    const bytes = Buffer.from(first.genesisHash, 'base64');
    bytes[31] ^= 1;
    expect(() =>
      validateRegistry([
        first,
        { ...second, genesisHash: bytes.toString('base64') },
      ])
    ).toThrow('Duplicate network identity');
  });

  it.each([
    [{ claims: true }, 'Claims require Mimir'],
    [{ messaging: { storageScope: '' } }, 'Messaging requires Mimir and Envoi'],
    [
      {
        messaging: { storageScope: '' },
        mimir: { apiUrl: 'https://example.com' },
      },
      'Messaging requires Mimir and Envoi',
    ],
  ] as const)(
    'rejects capabilities with missing dependencies: %j',
    (capabilities, message) => {
      expect(() =>
        validateRegistry([
          {
            ...NETWORK_REGISTRY[0],
            capabilities,
          } as (typeof NETWORK_REGISTRY)[number],
        ])
      ).toThrow(message);
    }
  );

  it('rejects two networks offering Envoi', () => {
    const [first, second] = NETWORK_REGISTRY;
    expect(() =>
      validateRegistry([
        first,
        { ...second, capabilities: { envoi: first.capabilities.envoi } },
      ])
    ).toThrow('Only one network may offer Envoi');
  });

  it('allows only one name service on a network', () => {
    const cfg = NETWORK_REGISTRY[0];
    expect(() =>
      validateRegistry([
        {
          ...cfg,
          capabilities: {
            ...cfg.capabilities,
            names: { provider: 'nfd', apiUrl: 'https://example.com' },
          },
        },
      ])
    ).toThrow('One name service per network');
  });

  it('requires HTTPS for the name service', () => {
    expect(() =>
      validateRegistry([
        {
          ...NETWORK_REGISTRY[1],
          capabilities: {
            names: { provider: 'nfd', apiUrl: 'http://example.com' },
          },
        },
      ])
    ).toThrow('Network URLs must use https');
  });

  it('rejects insecure endpoint and capability URLs', () => {
    const cfg = NETWORK_REGISTRY[0];
    expect(() =>
      validateRegistry([
        { ...cfg, algod: { ...cfg.algod, url: 'http://example.com' } },
      ])
    ).toThrow('Network URLs must use https');
    expect(() =>
      validateRegistry([
        { ...cfg, capabilities: { mimir: { apiUrl: 'http://example.com' } } },
      ])
    ).toThrow('Network URLs must use https');
    expect(() =>
      validateRegistry([
        {
          ...cfg,
          explorer: { ...cfg.explorer, tx: 'http://example.com/{id}' },
        },
      ])
    ).toThrow('Network URLs must use https');
  });

  it.each([
    ['voi-mainnet', NetworkId.VOI_MAINNET],
    ['voimain-v1.0', NetworkId.VOI_MAINNET],
    ['voi', NetworkId.VOI_MAINNET],
    ['algorand-mainnet', NetworkId.ALGORAND_MAINNET],
    ['algorand', NetworkId.ALGORAND_MAINNET],
    ['mainnet-v1.0', NetworkId.ALGORAND_MAINNET],
    ['algorand-testnet', 'algorand-testnet'],
    ['testnet-v1.0', 'algorand-testnet'],
  ])('resolves alias %s', (alias, id) => {
    expect(networkByAlias(alias)?.id).toBe(id);
  });

  it('derives identity lookups and preserves explorer paths', () => {
    for (const cfg of NETWORK_REGISTRY) {
      expect(networkByChainId(chainIdFor(cfg))).toBe(cfg);
      expect(
        networkByGenesisHashHex(
          Buffer.from(cfg.genesisHash, 'base64').toString('hex')
        )
      ).toBe(cfg);
    }
    expect(networkByAlias('unknown')).toBeUndefined();
    expect(networkByChainId('unknown')).toBeUndefined();
    expect(explorerUrl(NetworkId.VOI_MAINNET, 'tx', 'TX')).toBe(
      'https://block.voi.network/explorer/transaction/TX'
    );
    expect(explorerUrl(NetworkId.ALGORAND_MAINNET, 'address', 'ADDR')).toBe(
      'https://allo.info/account/ADDR'
    );
  });

  it('declares Réti staking on Algorand mainnet and testnet only', () => {
    const withReti = Object.fromEntries(
      NETWORK_REGISTRY.filter((cfg) => cfg.capabilities.reti).map((cfg) => [
        cfg.id,
        cfg.capabilities.reti?.registryAppId,
      ])
    );
    expect(withReti).toEqual({
      [NetworkId.ALGORAND_MAINNET]: 2714516089,
      'algorand-testnet': 734834614,
    });
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])(
    'rejects a Réti registry id of %s',
    (registryAppId) => {
      const cfg = NETWORK_REGISTRY[1];
      expect(() =>
        validateRegistry([
          {
            ...cfg,
            capabilities: { ...cfg.capabilities, reti: { registryAppId } },
          },
        ])
      ).toThrow('Invalid Réti registry id');
    }
  );

  it('pins one https NFDomains host for Réti on each network that has it', () => {
    expect(
      NETWORK_REGISTRY.filter((cfg) => cfg.capabilities.reti).map(
        (cfg) => cfg.capabilities.reti?.nfdApiUrl
      )
    ).toEqual(['https://api.nf.domains', 'https://api.testnet.nf.domains']);
    const cfg = NETWORK_REGISTRY[1];
    expect(() =>
      validateRegistry([
        {
          ...cfg,
          capabilities: {
            ...cfg.capabilities,
            reti: { registryAppId: 1, nfdApiUrl: 'http://api.nf.domains' },
          },
        },
      ])
    ).toThrow('Network URLs must use https');
  });
});

it('uses Pera only for Algorand mainnet', () => {
  expect(
    NETWORK_REGISTRY.filter((cfg) => cfg.capabilities.assetMetadata).map(
      (cfg) => cfg.id
    )
  ).toEqual([NetworkId.ALGORAND_MAINNET]);
});

it.each(['apiUrl', 'explorerAssetUrl'])(
  'requires HTTPS for Pera %s',
  (field) => {
    const assetMetadata = {
      provider: 'pera' as const,
      apiUrl: 'https://example.com',
      explorerAssetUrl: 'https://example.com/{id}',
      [field]: 'http://example.com',
    };
    expect(() =>
      validateRegistry([
        { ...NETWORK_REGISTRY[0], capabilities: { assetMetadata } },
      ])
    ).toThrow('Network URLs must use https');
  }
);
