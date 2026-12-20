import { customConfig } from '@/__tests__/fixtures/customNetwork';
import { EnvoiService } from '@/services/envoi';
import { setCustomNetworks } from '@/services/network/config';
import { getNameProvider } from '..';
import { NfdNameService } from '../nfd';

afterEach(() => setCustomNetworks([]));

it('keeps Envoi on Voi', () => {
  const provider = getNameProvider('voi-mainnet');
  expect(provider).toBeInstanceOf(EnvoiService);
  expect(provider?.isValidNameFormat('alice.voi')).toBe(true);
  expect(provider?.unresolvedMessage).toBe('Name not found');
});

it.each([
  ['algorand-mainnet', 'https://api.nf.domains'],
  ['algorand-testnet', 'https://api.testnet.nf.domains'],
])('uses the configured NFDomains service on %s', (id, apiUrl) => {
  const provider = getNameProvider(id);
  expect(provider).toBeInstanceOf(NfdNameService);
  expect(provider).toMatchObject({ apiUrl });
  expect(provider?.unresolvedMessage).toBe(
    "Name not found, or it can't receive payments (expired or for sale)"
  );
  expect(getNameProvider(id)).toBe(provider);
});

it('returns null without a name capability', () => {
  const custom = customConfig();
  setCustomNetworks([custom]);
  expect(getNameProvider(custom.id)).toBeNull();
  expect(getNameProvider(undefined)).toBeNull();
  expect(NfdNameService.forNetwork('voi-mainnet')).toBeNull();
});
