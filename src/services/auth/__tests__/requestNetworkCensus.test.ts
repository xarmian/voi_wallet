import fs from 'fs';
import path from 'path';

/**
 * Every signing request names its network: the controller refuses one that
 * doesn't (RequestNetworkMissingError), so a producer that dropped it would
 * only ever fail. This scan finds each request literal and each navigation to
 * the signing screen in src and checks that it carries `networkId`. The count
 * is pinned so a new producer is looked at.
 */
const src = path.resolve(__dirname, '../../..');
const PRODUCER =
  /:\s*UnifiedTransactionRequest\s*=\s*\{|navigate\(\s*'UniversalTransactionSigning'(?:\s+as\s+any)?\s*,\s*\{/g;

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' ? [] : files(file);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)
      ? [file]
      : [];
  });
}

/** The object literal opening at `open`, braces balanced. */
function literalAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open, i + 1);
  }
  throw new Error('unbalanced literal');
}

function producers(): { at: string; literal: string }[] {
  return files(src).flatMap((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return [...text.matchAll(PRODUCER)].map((match) => {
      const open = match.index! + match[0].length - 1;
      const line = text.slice(0, match.index).split('\n').length;
      return {
        at: `${path.relative(src, file)}:${line}`,
        literal: literalAt(text, open),
      };
    });
  });
}

it('every signing request producer names its network', () => {
  const found = producers();
  expect(found.filter(({ literal }) => !/\bnetworkId\b/.test(literal))).toEqual(
    []
  );
  // Five request literals and four navigations to the signing screen.
  expect(found.map(({ at }) => at.replace(/:\d+$/, '')).sort()).toEqual([
    'components/staking/StakingFlowParts.tsx',
    'screens/transaction/AppCallConfirmScreen.tsx',
    'screens/transaction/KeyregConfirmScreen.tsx',
    'screens/wallet/ClaimAllConfirmationScreen.tsx',
    'screens/wallet/ClaimTokenScreen.tsx',
    'screens/wallet/RekeyAccountScreen.tsx',
    'screens/wallet/SwapScreen.tsx',
    'screens/wallet/TransactionConfirmationScreen.tsx',
    'screens/wallet/UniversalTransactionSigningScreen.tsx',
  ]);
});
