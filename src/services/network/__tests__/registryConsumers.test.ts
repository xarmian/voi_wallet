/**
 * NETWORK_REGISTRY, NETWORK_CONFIGURATIONS and AVAILABLE_NETWORKS hold the
 * built-in networks only. Code that looks a network up by id must use
 * getNetworkConfig/findNetworkConfig, which also know custom networks. This
 * guard pins the files that read the built-in constants, each on purpose.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import path from 'path';

const SRC = path.join(__dirname, '../../..');

/** Every file allowed to read the built-in constants, and why. */
const BUILT_IN_ONLY_ON_PURPOSE: Record<string, string> = {
  'constants/nft.ts': 'built-in only on purpose: NFT indexers of built-ins',
  'utils/arc0090Uri.ts':
    'built-in only on purpose: links for a custom chain are unsupported',
  'screens/remoteSigner/TransactionReviewScreen.tsx':
    'built-in only on purpose: an offline signer refuses custom chains',
  'screens/wallet/DiscoverScreen.tsx':
    'built-in only on purpose: Discover serves built-in networks',
  'hooks/useCrossNetworkTotal.ts':
    'built-in only on purpose: no cross-network reads from custom nodes',
  'services/algorand-price/index.ts':
    'built-in only on purpose: pricing of built-in chains',
  'services/price/index.ts': 'built-in only on purpose: pricing of built-ins',
  'services/walletconnect/utils.ts':
    'built-in only on purpose: dApps are offered built-ins only',
  'services/walletconnect/config.ts':
    'built-in only on purpose: dApps are offered built-ins only',
  'services/walletconnect/v1/config.ts':
    'built-in only on purpose: v1 chain ids are built-ins only',
  'services/wallet/accountState.ts':
    'built-in only on purpose: cross-network account reads',
  'services/wallet/ownKeyCustody.ts':
    'built-in only on purpose: no addresses sent to custom nodes',
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === '__mocks__') continue;
      out.push(...sourceFiles(full));
    } else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

const CONSTANT =
  /\b(NETWORK_REGISTRY|NETWORK_CONFIGURATIONS|AVAILABLE_NETWORKS)\b/;

it('only the listed files read the built-in network constants', () => {
  const readers = sourceFiles(SRC)
    .map((file) => path.relative(SRC, file).split(path.sep).join('/'))
    .filter((file) => file !== 'services/network/config.ts')
    .filter((file) => CONSTANT.test(readFileSync(path.join(SRC, file), 'utf8')))
    .sort();
  expect(readers).toEqual(Object.keys(BUILT_IN_ONLY_ON_PURPOSE).sort());
});

it('every listed file says why', () => {
  for (const reason of Object.values(BUILT_IN_ONLY_ON_PURPOSE))
    expect(reason).toMatch(/^built-in only on purpose/);
});
