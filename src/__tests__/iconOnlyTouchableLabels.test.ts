/**
 * Guards that every icon-only touchable has an accessible name, and that no
 * accessible touchable silently swallows labelled touchables nested in it.
 *
 * Ionicons (src/components/common/Ionicons.tsx) hides the icon-font glyph from
 * screen readers, so a TouchableOpacity / Pressable / TouchableHighlight /
 * TouchableWithoutFeedback (or RectButton / BorderlessButton /
 * Animated.TouchableOpacity / AnimatedPressable) whose only content is an
 * Ionicons icon or an ActivityIndicator is announced as just "button", with no
 * hint of what it does.
 *
 * This walks src/**\/*.tsx (outside __tests__) with the TypeScript parser and
 * lists every such touchable whose children are only Ionicons / ActivityIndicator
 * (optionally wrapped in View / Animated.View), with no Text and no string
 * child, and that has neither an accessibilityLabel nor a spread of props.
 *
 * To fix a failure, add to the listed touchable's opening tag an
 * accessibilityLabel naming the action its onPress performs (an expression when
 * the action depends on state, e.g. show / hide password) and
 * accessibilityRole="button". A touchable with no onPress / onLongPress does
 * nothing, so instead mark it accessible={false}.
 *
 * Nested touchables: a touchable is accessible by default. On iOS an accessible
 * element with no accessibilityLabel speaks the joined labels of its
 * descendants, and VoiceOver never focuses the descendants themselves. So a
 * labelled button nested in an accessible, unlabelled touchable is unreachable
 * on iOS, and its label is read out as if the outer element performed it. The
 * outer touchable must either give itself an accessibilityLabel (and expose the
 * nested actions as accessibilityActions) or, when it is only a pass-through
 * wrapper or a backdrop, be marked accessible={false}.
 */
import * as fs from 'fs';
import * as path from 'path';

const ts = require('typescript');

const SRC_DIR = path.join(__dirname, '..');
const REPO_ROOT = path.join(SRC_DIR, '..');
const TOUCH =
  /^(TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|Pressable|RectButton|BorderlessButton|Animated\.TouchableOpacity|AnimatedPressable)$/;
const ICON = /^(Ionicons|ActivityIndicator)$/;

/**
 * Outer touchables allowed to keep nested labelled touchables while staying
 * accessible and unlabelled, as `path:line`, each with its reason. Keep empty
 * unless a row genuinely cannot follow either fix above.
 */
const NESTED_LABEL_ALLOWLIST: Record<string, string> = {};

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

function attrNames(opening: any, sf: any): string[] {
  return opening.attributes.properties.map((p: any) =>
    ts.isJsxSpreadAttribute(p) ? '...' : p.name.getText(sf)
  );
}

function findAttr(opening: any, sf: any, name: string): any {
  return opening.attributes.properties.find(
    (p: any) => ts.isJsxAttribute(p) && p.name.getText(sf) === name
  );
}

function isLiteralFalse(attr: any): boolean {
  return Boolean(
    attr?.initializer &&
    ts.isJsxExpression(attr.initializer) &&
    attr.initializer.expression?.kind === ts.SyntaxKind.FalseKeyword
  );
}

function openingOf(n: any): any {
  if (ts.isJsxElement(n)) return n.openingElement;
  if (ts.isJsxSelfClosingElement(n)) return n;
  return null;
}

interface Scan {
  files: number;
  touchables: number;
  unlabelledIconOnly: string[];
  nestedLabelSwallowed: string[];
}

function scan(): Scan {
  const result: Scan = {
    files: 0,
    touchables: 0,
    unlabelledIconOnly: [],
    nestedLabelSwallowed: [],
  };
  for (const file of listTsxFiles(SRC_DIR).sort()) {
    result.files++;
    const sf = ts.createSourceFile(
      file,
      fs.readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    const where = (n: any): string => {
      const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
      return `${path.relative(REPO_ROOT, file)}:${line + 1}`;
    };
    const visit = (n: any): void => {
      const opening = openingOf(n);
      if (opening && TOUCH.test(opening.tagName.getText(sf))) {
        result.touchables++;
      }
      if (
        ts.isJsxElement(n) &&
        TOUCH.test(n.openingElement.tagName.getText(sf))
      ) {
        const attrs = attrNames(n.openingElement, sf);
        const notAccessible = isLiteralFalse(
          findAttr(n.openingElement, sf, 'accessible')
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
            if (ICON.test(t)) icons++;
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
          if (hasHandler || !notAccessible) {
            result.unlabelledIconOnly.push(where(n));
          }
        }

        if (!notAccessible && !attrs.includes('accessibilityLabel')) {
          let swallows = false;
          const nested = (c: any): void => {
            const o = openingOf(c);
            if (o) {
              const hidden = findAttr(o, sf, 'accessibilityElementsHidden');
              // A hidden subtree adds nothing to the outer element's label.
              if (hidden && !isLiteralFalse(hidden)) return;
              if (
                TOUCH.test(o.tagName.getText(sf)) &&
                findAttr(o, sf, 'accessibilityLabel')
              ) {
                swallows = true;
              }
            }
            ts.forEachChild(c, nested);
          };
          n.children.forEach(nested);
          if (swallows) result.nestedLabelSwallowed.push(where(n));
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return result;
}

describe('icon-only touchables', () => {
  const result = scan();

  it('scans the whole source tree', () => {
    // Floors a little below the real counts (183 files, 418 touchables), so a
    // broken walk cannot pass by scanning nothing.
    expect(result.files).toBeGreaterThan(170);
    expect(result.touchables).toBeGreaterThan(400);
  });

  it('all have an accessibilityLabel', () => {
    expect(result.unlabelledIconOnly).toEqual([]);
  });

  it('are not swallowed by an accessible, unlabelled outer touchable', () => {
    expect(
      result.nestedLabelSwallowed.filter(
        (row) => !(row in NESTED_LABEL_ALLOWLIST)
      )
    ).toEqual([]);
  });
});
