/**
 * Post-quantum signing is default-deny: SecureKeyManager.signTransaction
 * refuses a falcon route unless the caller opts in. Only the paths the design
 * supports may opt in (TransactionService send/sign/rekey, ASA opt-in/out,
 * unifiedSigner transfers, rekeys, keyreg, app calls, the batch signer for a
 * session-bound dApp batch or a registered wallet-built group only, and the
 * chat payments that sendMessage and sendGroupNote build).
 * This walks every source file's syntax
 * tree and maps each use of the opt-in key to its file and enclosing
 * function, so a new opt-in anywhere else (the remote signer, the rest of
 * messaging, the batch planner) fails here.
 *
 * The key must appear only as an identifier: a string or computed key would
 * hide from this check, so the raw text count must equal the identifier
 * count (comments don't name the key either).
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const root = path.resolve(__dirname, '../../..');
const KEY = 'allowPostQuantum';

/** file (relative to src) -> functions allowed to name the opt-in. */
const ALLOWED: Record<string, string[]> = {
  // The options type, and the check that reads it.
  'services/secure/keyManager.ts': ['<type>', 'signFalcon'],
  // The send entry points take the opt-in from their caller and thread it
  // (as the options type) through signing; they never set it themselves.
  'services/transactions/index.ts': [
    'sendTransaction',
    'sendRekeyTransaction',
    'sendRekeyReverseTransaction',
  ],
  'services/transactions/asa.ts': ['submitAsaOptIn', 'submitAsaOptOut'],
  'services/transactions/unifiedSigner.ts': [
    'signStandardTransfer',
    'signRekeyTransaction',
    'signKeyregTransaction',
    'signApplTransaction',
    // Only for a batch bound to a dApp session or a registered wallet-built
    // group; other in-app batches refuse whole.
    'signWalletConnectBatch',
  ],
  // Only with the check that the transaction is the message it built.
  'services/messaging/index.ts': ['sendMessage'],
  'services/messaging/groups/send.ts': ['sendGroupNote'],
};

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' || entry.name === '__mocks__'
        ? []
        : sources(file);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [file]
      : [];
  });
}

function nameOf(node: ts.Node): string | undefined {
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isFunctionExpression(node)) &&
    node.name
  ) {
    return node.name.getText();
  }
  if (
    (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent)
  ) {
    return node.parent.name.getText();
  }
  if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) {
    return '<type>';
  }
  return undefined;
}

/** The nearest named function (or type) around `node`; '<module>' if none. */
function enclosing(node: ts.Node): string {
  for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
    const name = nameOf(p);
    if (name) return name;
  }
  return '<module>';
}

interface Use {
  file: string;
  fn: string;
}

function scan(): { uses: Use[]; textCounts: Record<string, number> } {
  const uses: Use[] = [];
  const textCounts: Record<string, number> = {};
  for (const abs of sources(root)) {
    const text = fs.readFileSync(abs, 'utf8');
    if (!text.includes(KEY)) continue;
    const file = path.relative(root, abs).split(path.sep).join('/');
    textCounts[file] = text.split(KEY).length - 1;
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    );
    const visit = (node: ts.Node) => {
      if (ts.isIdentifier(node) && node.text === KEY) {
        uses.push({ file, fn: enclosing(node) });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { uses, textCounts };
}

const { uses, textCounts } = scan();

describe('post-quantum opt-in allow-list', () => {
  it('every use of the opt-in is in an allowed file and function', () => {
    const outside = uses.filter((u) => !(ALLOWED[u.file] ?? []).includes(u.fn));
    expect(outside).toEqual([]);
  });

  it('every allowed function does name the opt-in (the list does not rot)', () => {
    const missing = Object.entries(ALLOWED).flatMap(([file, fns]) =>
      fns
        .filter((fn) => !uses.some((u) => u.file === file && u.fn === fn))
        .map((fn) => `${file}:${fn}`)
    );
    expect(missing).toEqual([]);
  });

  it('the key appears only as an identifier (no string or computed keys, no comments)', () => {
    const counted: Record<string, number> = {};
    for (const u of uses) counted[u.file] = (counted[u.file] ?? 0) + 1;
    expect(counted).toEqual(textCounts);
  });

  it('TransactionService threads the caller opt-in and never sets it itself', () => {
    const text = fs.readFileSync(
      path.join(root, 'services/transactions/index.ts'),
      'utf8'
    );
    expect(text).not.toMatch(new RegExp(`${KEY}\\s*:\\s*true`));
  });

  it('the WalletConnect service, the remote signer, the batch planner and messaging outside the two checked payment functions never opt in', () => {
    const banned = uses.filter(
      (u) =>
        u.file.startsWith('services/walletconnect/') ||
        u.file.startsWith('services/remoteSigner/') ||
        (u.file.startsWith('services/messaging/') &&
          !(
            (u.file === 'services/messaging/index.ts' &&
              u.fn === 'sendMessage') ||
            (u.file === 'services/messaging/groups/send.ts' &&
              u.fn === 'sendGroupNote')
          )) ||
        u.file.startsWith('screens/') ||
        (u.file === 'services/transactions/unifiedSigner.ts' &&
          ['planBatch', 'planBatchEntry'].includes(u.fn))
    );
    expect(banned).toEqual([]);
  });

  it('sendMessage opts in once, together with its checks of the lock and the transaction', () => {
    const text = fs.readFileSync(
      path.join(root, 'services/messaging/index.ts'),
      'utf8'
    );
    expect(textCounts['services/messaging/index.ts']).toBe(1);
    expect(text).toMatch(
      new RegExp(
        `${KEY}: true,\\s*beforeSign: \\(txns\\) => \\{\\s*if \\(!AppLockSignal\\.isUnlocked\\(\\)\\)\\s*throw new Error\\([^()]*\\);\\s*fee = assertMessagePayment\\(txns, params, maxFee\\)\\.fee;`
      )
    );
  });

  it('sendGroupNote opts in once, with lock and payment checks, and stays private', () => {
    const file = 'services/messaging/groups/send.ts';
    expect(textCounts[file]).toBe(1);
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    expect(text).toMatch(
      new RegExp(
        `${KEY}: true,\\s*beforeSign: \\(txns\\) => \\{\\s*if \\(!AppLockSignal\\.isUnlocked\\(\\)\\)\\s*throw new Error\\([^()]*\\);\\s*fee = assertMessagePayment\\(txns, params, maxFee\\)\\.fee;`
      )
    );
    const source = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true
    );
    const exported = source.statements.filter(
      (node) =>
        ts.isExportDeclaration(node) ||
        ts.isExportAssignment(node) ||
        (ts.canHaveModifiers(node) &&
          ts
            .getModifiers(node)
            ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
    );
    expect(exported.map(nameOf).sort()).toEqual([
      'joinGroup',
      'sendGroupInvites',
      'sendGroupMessage',
      'sendProposalNote',
    ]);
  });

  it('group creation cannot import the send module', () => {
    const file = path.join(root, 'services/messaging/groups/create.ts');
    const importsSend = (source: string) =>
      ts
        .preProcessFile(source, true, true)
        .importedFiles.some(({ fileName }) =>
          /(?:^|\/)send(?:\.[jt]s)?$/.test(fileName)
        );
    expect(importsSend("import { joinGroup } from './send';")).toBe(true);
    expect(importsSend("require('@/services/messaging/groups/send')")).toBe(
      true
    );
    expect(importsSend("import('./send.ts')")).toBe(true);
    if (fs.existsSync(file))
      expect(importsSend(fs.readFileSync(file, 'utf8'))).toBe(false);
  });

  it('the batch signer opts in only for a session-bound or wallet-built batch', () => {
    const text = fs.readFileSync(
      path.join(root, 'services/transactions/unifiedSigner.ts'),
      'utf8'
    );
    // planBatch marks an entry Falcon only for a session-bound batch or a
    // wallet-built group whose registration it took; any other in-app batch
    // with a post-quantum signer is refused there.
    expect(text).toMatch(
      new RegExp(
        `params\\.sessionBinding\\s*\\|\\|\\s*params\\.walletBuiltFees\\s*\\?\\s*\\(\\{\\s*${KEY}\\s*:\\s*true\\s*\\}\\s*as const\\)\\s*:\\s*undefined`
      )
    );
  });
});
