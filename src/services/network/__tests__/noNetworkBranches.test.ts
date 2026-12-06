import fs from 'fs';
import path from 'path';

// Files that still name a network outside the registry. The set only shrinks:
// removing a file's last branch must remove its entry, and a new branch fails.
const PENDING_FILES = new Set([
  'screens/wallet/AccountInfoScreen.tsx',
  'utils/accountKeyType.ts',
]);
const src = path.resolve(__dirname, '../../..');
// Where networks are defined: the registry, and the id constants it uses.
// Other files named config.ts (WalletConnect's, for one) are scanned like any
// other.
const NETWORK_TYPES_FILE = path.join('types', 'network.ts');
const DEFINITION_FILES = new Set([
  path.join('services', 'network', 'config.ts'),
  NETWORK_TYPES_FILE,
]);
// A named network by id constant, id literal, or a lookup by literal alias.
const NETWORK_BRANCH =
  /NetworkId\.(?:VOI|ALGORAND)_MAINNET|['"](?:voi-mainnet|algorand-mainnet|algorand-testnet)['"]|networkByAlias\(\s*['"](?:voi|algorand)['"]/;
function matchingFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' ? [] : matchingFiles(file);
    if (
      !/\.tsx?$/.test(entry.name) ||
      /\.(test|spec)\./.test(entry.name) ||
      DEFINITION_FILES.has(path.relative(src, file))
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
it('the network types name only the two id constants', () => {
  const lines = fs
    .readFileSync(path.join(src, NETWORK_TYPES_FILE), 'utf8')
    .split('\n')
    .filter((line) => new RegExp(NETWORK_BRANCH.source).test(line))
    .map((line) => line.trim());
  expect(lines).toEqual([
    "VOI_MAINNET: 'voi-mainnet',",
    "ALGORAND_MAINNET: 'algorand-mainnet',",
  ]);
});
