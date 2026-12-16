import fs from 'fs';
import path from 'path';
import ts from 'typescript';

it('limits payment rekey construction to wallet rekeys and buildChange', () => {
  const root = path.resolve(__dirname, '../../..');
  const sites: string[] = [];
  function scan(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__') scan(file);
        continue;
      }
      if (!/\.[jt]sx?$/.test(file) || entry.name.includes('.test.')) continue;
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes('rekeyTo')) continue;
      const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true
      );
      function visit(n: ts.Node) {
        if (
          (ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) &&
          n.name.getText(source).replace(/['"]/g, '') === 'rekeyTo'
        ) {
          // A saved change describes the confirmed transaction without building it.
          if (ts.isObjectLiteralExpression(n.parent)) {
            const fields = n.parent.properties.map((p) =>
              p.name?.getText(source)
            );
            if (
              ['txId', 'round', 'intra', 'lease'].every((k) =>
                fields.includes(k)
              ) &&
              fields.every(
                (k) =>
                  !k ||
                  [
                    'txId',
                    'round',
                    'intra',
                    'lease',
                    'proposal',
                    'rekeyTo',
                  ].includes(k)
              )
            )
              return;
          }
          // These two objects report transaction dangers without constructing a transaction.
          const name = path.relative(root, file);
          const value = ts.isPropertyAssignment(n)
            ? n.initializer.getText(source)
            : '';
          if (
            !(
              name === 'services/remoteSigner/index.ts' &&
              value === 'dangers.rekeyTo'
            ) &&
            !(
              name === 'utils/transactionDangers.ts' &&
              value === 'encodeMaybeAddress(txn.rekeyTo)'
            )
          ) {
            if (name === 'services/messaging/groups/changeShape.ts') {
              const owner = ts.findAncestor(n, ts.isFunctionDeclaration);
              expect(owner?.name?.text).toBe('buildChange');
            }
            sites.push(name);
          }
        }
        if (
          ts.isBinaryExpression(n) &&
          n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          /rekeyTo['"\]]*$/.test(n.left.getText(source))
        )
          sites.push(path.relative(root, file));
        ts.forEachChild(n, visit);
      }
      visit(source);
    }
  }
  scan(root);
  expect(sites.sort()).toEqual([
    'services/messaging/groups/changeShape.ts',
    // Signature verification rebuilds received payments.
    'services/messaging/txnProof.ts',
    'services/transactions/index.ts',
    'services/transactions/index.ts',
  ]);
});
