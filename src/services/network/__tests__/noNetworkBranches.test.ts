import fs from 'fs';
import path from 'path';

// Files that still name a network outside the registry. The set only shrinks:
// removing a file's last branch must remove its entry, and a new branch fails.
const PENDING_FILES = new Set([
  'components/assets/AssetOptInModal.tsx',
  'components/assets/MultiNetworkAssetItem.tsx',
  'components/auth-account/AuthAccountDiscovery.tsx',
  'screens/app/AppInfoModal.tsx',
  'screens/social/useMessagingSigner.ts',
  'screens/transaction/AppCallConfirmScreen.tsx',
  'screens/transaction/KeyregConfirmScreen.tsx',
  'screens/wallet/AccountInfoScreen.tsx',
  'screens/wallet/AssetDetailScreen.tsx',
  'screens/wallet/ClaimAllConfirmationScreen.tsx',
  'screens/wallet/ClaimTokenScreen.tsx',
  'screens/wallet/HomeScreen.tsx',
  'screens/wallet/MultiNetworkAssetScreen.tsx',
  'screens/wallet/NFTScreen.tsx',
  'screens/wallet/RekeyAccountScreen.tsx',
  'screens/wallet/SwapScreen.tsx',
  'services/deeplink/index.ts',
  'services/messaging/index.ts',
  'services/messaging/keyRegistry.ts',
  'services/network/multi-network.ts',
  'services/token-mapping/excludedTokens.ts',
  'services/token-mapping/index.ts',
  'services/transactions/asa.ts',
  'services/walletconnect/config.ts',
  'services/walletconnect/v1/config.ts',
  'types/network.ts',
  'utils/accountKeyType.ts',
  'utils/arc0090Uri.ts',
  'utils/tokenImages.ts',
]);
const src = path.resolve(__dirname, '../../..');
// Only the registry itself may name a network. Other files named config.ts
// (WalletConnect's, for one) are scanned like any other.
const REGISTRY_FILE = path.join('services', 'network', 'config.ts');
// A named network by id constant, id literal, or a lookup by literal alias.
const NETWORK_BRANCH =
  /NetworkId\.(?:VOI|ALGORAND)_MAINNET|['"](?:voi-mainnet|algorand-mainnet)['"]|networkByAlias\(\s*['"](?:voi|algorand)['"]/;
function matchingFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' ? [] : matchingFiles(file);
    if (
      !/\.tsx?$/.test(entry.name) ||
      /\.(test|spec)\./.test(entry.name) ||
      path.relative(src, file) === REGISTRY_FILE
    )
      return [];
    return NETWORK_BRANCH.test(fs.readFileSync(file, 'utf8'))
      ? [path.relative(src, file)]
      : [];
  });
}
it('network branches are confined to the exact pending set', () => {
  expect(matchingFiles(src).sort()).toEqual([...PENDING_FILES].sort());
});
