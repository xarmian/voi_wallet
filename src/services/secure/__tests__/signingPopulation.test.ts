import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const root = path.resolve(__dirname, '../../..');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === 'dev' || entry.name === '__tests__'
        ? []
        : sources(file);
    return /\.[jt]sx?$/.test(entry.name) && !entry.name.includes('.test.')
      ? [file]
      : [];
  });
}

// Reprints the parsed source, so a comment that only mentions a call doesn't
// count, and a '//' or '/*' inside a string isn't taken for a comment.
function withoutComments(file: string, text: string): string {
  return ts
    .createPrinter({ removeComments: true })
    .printFile(ts.createSourceFile(file, text, ts.ScriptTarget.Latest));
}

const files = sources(root).map((file) => ({
  file,
  name: path.relative(root, file),
  text: fs.readFileSync(file, 'utf8'),
}));

// The files that sign, or ask the key manager or a Ledger to, found by the call
// forms below. This is a text match: a call through a destructured or stored
// reference is not seen. Group approvals and the Ledger chat key have their own
// lists (groupApprovalPopulation, ledgerAuthPopulation). Add a file here only
// with a review of what it signs and of the authentication in front of it.
it.each<[string, RegExp, string[]]>([
  [
    'SecureKeyManager.signTransaction',
    /\bSecureKeyManager\s*\??\.\s*signTransaction\s*\(/,
    [
      'services/transactions/asa.ts',
      'services/transactions/index.ts',
      'services/transactions/unifiedSigner.ts',
    ],
  ],
  [
    'ledgerAlgorandService.signTransaction',
    /\bledgerAlgorandService\s*\??\.\s*signTransaction\s*\(/,
    ['services/secure/keyManager.ts'],
  ],
  [
    'a direct signature (algosdk.signTransaction, signTxn, nacl.sign.detached)',
    /\balgosdk\s*\.\s*signTransaction\s*\(|\.\s*signTxn\s*\(|\bnacl\s*\.\s*sign\s*\.\s*detached\s*\(/,
    [
      'screens/remoteSigner/ImportFromOnlineWalletScreen.tsx',
      'screens/remoteSigner/SignatureDisplayScreen.tsx',
      'services/messaging/keyDerivation.ts',
      'services/remoteSigner/index.ts',
      'services/secure/keyManager.ts',
    ],
  ],
  [
    // The library that has the device sign a transaction.
    'the Ledger Algorand app',
    /@ledgerhq\/hw-app-algorand/,
    ['services/ledger/algorand.ts'],
  ],
  [
    // Its definition, and the key manager.
    'signWithEntropy',
    /\bsignWithEntropy\s*\(/,
    ['services/secure/falcon/falconKeys.ts', 'services/secure/keyManager.ts'],
  ],
  [
    // A renamed import would hide a call from the rows above.
    'a renamed SecureKeyManager or ledgerAlgorandService',
    /\b(SecureKeyManager|ledgerAlgorandService)\s+as\s+\w/,
    [],
  ],
  [
    // The signer's approval: given only by the screen that shows the request
    // and authenticates, spent only by the screen that signs. The definitions
    // are not calls.
    'mintReviewAck',
    /(?<!function\s)\bmintReviewAck\s*\(/,
    ['screens/remoteSigner/TransactionReviewScreen.tsx'],
  ],
  [
    'consumeReviewAck',
    /(?<!function\s)\bconsumeReviewAck\s*\(/,
    ['screens/remoteSigner/SignatureDisplayScreen.tsx'],
  ],
  [
    'a renamed mintReviewAck or consumeReviewAck',
    /\b(mintReviewAck|consumeReviewAck)\s+as\s+\w/,
    [],
  ],
])('keeps %s within its reviewed population', (call, pattern, expected) => {
  const found = files
    // The raw match first: only a file that names the call is parsed.
    .filter(
      ({ file, text }) =>
        pattern.test(text) && pattern.test(withoutComments(file, text))
    )
    .map(({ name }) => name)
    .sort();
  const problems =
    JSON.stringify(found) === JSON.stringify(expected)
      ? []
      : [`${call} found in: ${found.join(', ')}`];
  expect(problems).toEqual([]);
});
