/**
 * Guards that every icon-only touchable has an accessible name.
 *
 * Ionicons (src/components/common/Ionicons.tsx) hides the icon-font glyph from
 * screen readers, so a TouchableOpacity / Pressable / TouchableHighlight /
 * TouchableWithoutFeedback (or RectButton / BorderlessButton /
 * Animated.TouchableOpacity) whose only content is an Ionicons icon is
 * announced as just "button", with no hint of what it does.
 *
 * This walks src/**\/*.tsx (outside __tests__) with the TypeScript parser and
 * lists every such touchable whose children are only Ionicons (optionally
 * wrapped in View / Animated.View), with no Text and no string child, and that
 * has neither an accessibilityLabel nor a spread of props.
 *
 * To fix a failure, add to the listed touchable's opening tag an
 * accessibilityLabel naming the action its onPress performs (an expression when
 * the action depends on state, e.g. show / hide password) and
 * accessibilityRole="button". A touchable with no onPress / onLongPress does
 * nothing, so instead mark it accessible={false}.
 */
import * as fs from 'fs';
import * as path from 'path';

const ts = require('typescript');

const SRC_DIR = path.join(__dirname, '..');
const REPO_ROOT = path.join(SRC_DIR, '..');
const TOUCH =
  /^(TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|Pressable|RectButton|BorderlessButton|Animated\.TouchableOpacity)$/;

function listTsxFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__' && entry.name !== 'node_modules') {
        listTsxFiles(p, out);
      }
    } else if (p.endsWith('.tsx')) {
      out.push(p);
    }
  }
  return out;
}

function findUnlabelledIconOnlyTouchables(): string[] {
  const rows: string[] = [];
  for (const file of listTsxFiles(SRC_DIR).sort()) {
    const sf = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    const visit = (n: any): void => {
      if (
        ts.isJsxElement(n) &&
        TOUCH.test(n.openingElement.tagName.getText(sf))
      ) {
        const attrs: string[] = n.openingElement.attributes.properties.map(
          (p: any) => (ts.isJsxSpreadAttribute(p) ? '...' : p.name.getText(sf))
        );
        let icons = 0;
        let texts = 0;
        let other = 0;
        const inner = (c: any): void => {
          if (ts.isJsxText(c) && c.getText(sf).trim()) texts++;
          if (
            ts.isJsxExpression(c) &&
            c.expression &&
            (ts.isStringLiteral(c.expression) ||
              ts.isTemplateExpression(c.expression))
          ) {
            texts++;
          }
          if (ts.isJsxSelfClosingElement(c) || ts.isJsxOpeningElement(c)) {
            const t = c.tagName.getText(sf);
            if (t === 'Ionicons') icons++;
            else if (/Text$/.test(t)) texts++;
            else if (!/^(View|Animated\.View)$/.test(t)) other++;
          }
          ts.forEachChild(c, inner);
        };
        inner(n);
        // `other` counts the touchable's own opening element, hence <= 1.
        if (
          icons > 0 &&
          texts === 0 &&
          other <= 1 &&
          !attrs.includes('accessibilityLabel') &&
          !attrs.includes('...')
        ) {
          const hasHandler =
            attrs.includes('onPress') || attrs.includes('onLongPress');
          // A touchable with no press handler performs no action, so there is
          // nothing to name; it is exempt only when it is also explicitly
          // removed from the accessibility tree with accessible={false}.
          const notAccessible = n.openingElement.attributes.properties.some(
            (p: any) =>
              ts.isJsxAttribute(p) &&
              p.name.getText(sf) === 'accessible' &&
              p.initializer &&
              ts.isJsxExpression(p.initializer) &&
              p.initializer.expression?.kind === ts.SyntaxKind.FalseKeyword
          );
          if (hasHandler || !notAccessible) {
            const rel = path.relative(REPO_ROOT, file);
            const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
            rows.push(`${rel}:${line + 1}`);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return rows;
}

describe('icon-only touchables', () => {
  it('all have an accessibilityLabel', () => {
    expect(findUnlabelledIconOnlyTouchables()).toEqual([]);
  });
});
