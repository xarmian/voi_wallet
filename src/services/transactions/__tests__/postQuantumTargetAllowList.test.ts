/**
 * A post-quantum record becomes a rekey target only for the upgrade: the
 * rekey custody checks admit one only when the caller passes
 * `postQuantumTarget`, and only the upgrade service passes it. This walks
 * every source file's syntax tree and maps each use of the key to its file
 * and enclosing function, so passing it anywhere else (the screen's own
 * rekey, the auth controller, WalletConnect) fails here.
 *
 * The key must appear only as an identifier: a string or computed key would
 * hide from this check, so the raw text count must equal the identifier
 * count (comments don't name the key either).
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const root = path.resolve(__dirname, '../../..');
const KEY = 'postQuantumTarget';

/** file (relative to src) -> functions allowed to name the key. */
const ALLOWED: Record<string, string[]> = {
  // The custody checks and the rekey builder and sender, which take it from
  // their caller and thread it; they never set it themselves.
  'services/transactions/index.ts': [
    'signsAfterRekey',
    'assertSignsAfterRekey',
    'buildRekeyTransaction',
    'sendRekeyTransaction',
  ],
  // The one caller that sets it.
  'services/wallet/postQuantumUpgrade.ts': ['upgradeToPostQuantum'],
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

describe('post-quantum rekey target allow-list', () => {
  it('every use of the key is in an allowed file and function', () => {
    const outside = uses.filter((u) => !(ALLOWED[u.file] ?? []).includes(u.fn));
    expect(outside).toEqual([]);
  });

  it('every allowed function does name the key (the list does not rot)', () => {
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

  it('only the upgrade sets it', () => {
    const setting = Object.keys(textCounts).filter((file) =>
      new RegExp(`${KEY}\\s*:\\s*true\\b`).test(
        fs.readFileSync(path.join(root, file), 'utf8')
      )
    );
    expect(setting).toEqual(['services/wallet/postQuantumUpgrade.ts']);
  });
});
