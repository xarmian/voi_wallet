import fs from 'fs';
import path from 'path';

// These UI and legacy multi-network consumers are intentionally retained in U1.
// Removing a branch must also remove its entry; adding a branch fails the guard.
const PENDING_FILES = new Set([
  'components/assets/AssetOptInModal.tsx',
  'components/assets/MultiNetworkAssetItem.tsx',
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
  'types/network.ts',
  'utils/accountKeyType.ts',
  'utils/tokenImages.ts',
]);
const src = path.resolve(__dirname, '../../..');
function matchingFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' ? [] : matchingFiles(file);
    if (
      !/\.tsx?$/.test(entry.name) ||
      /\.(test|spec)\./.test(entry.name) ||
      entry.name === 'config.ts'
    )
      return [];
    return /NetworkId\.(?:VOI|ALGORAND)_MAINNET|['"](?:voi-mainnet|algorand-mainnet)['"]/.test(
      fs.readFileSync(file, 'utf8')
    )
      ? [path.relative(src, file)]
      : [];
  });
}
it('network branches are confined to the exact pending set', () => {
  expect(matchingFiles(src).sort()).toEqual([...PENDING_FILES].sort());
});
