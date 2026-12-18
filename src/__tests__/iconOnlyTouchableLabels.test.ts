/**
 * Guards that every icon-only touchable has an accessible name, and that no
 * accessible touchable silently swallows labelled touchables, switches or text
 * fields nested in it.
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
 * It checks each possible render separately, not the union of every branch:
 * a button rendering `{busy ? <ActivityIndicator /> : <Text>Save</Text>}` is
 * icon-only while busy, so a screen reader announces a nameless button then.
 * Give such a button an accessibilityLabel built from the same expression as
 * its visible text (usually its idle text; where the component already words
 * the busy state, as with "Connecting...", that wording is kept) and
 * accessibilityState={{ busy }}.
 *
 * It reads JSX only as written inside the touchable: content held in a
 * variable or returned by a helper call is not followed. Only conditionals
 * that are themselves JSX children branch; one inside a callback (`.map`),
 * behind `||` / `??` or wrapped in `as` / `!` counts all its branches at once.
 * Fragments are transparent, any tag ending in Text counts as text, and
 * wrappers other than View / Animated.View count as other content.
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
 *
 * The same holds for a <Switch> (or the app's <ThemedSwitch>, which renders
 * one) nested in an accessible touchable:
 * VoiceOver cannot reach it, so the outer touchable must name the row with an
 * accessibilityLabel and carry the switch's value as an accessibilityState
 * object literal with a `checked` key, and the Switch itself must be hidden on
 * both platforms (accessibilityElementsHidden for iOS, importantForAccessibility
 * "no-hide-descendants" or "no" for Android, where TalkBack would otherwise
 * focus it as a second, nameless switch). Otherwise the outer must be marked
 * accessible={false}. A <TextInput> element nested in an accessible touchable
 * cannot be focused for editing on iOS, and no label on the outer helps, so
 * only accessible={false} on the outer passes. Only those exact tags are
 * matched: any other wrapper component around a text field or toggle is not
 * followed.
 * A subtree under an ancestor marked accessibilityElementsHidden is skipped,
 * except that a Switch in it is still checked: that attribute does not hide
 * it from TalkBack.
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

/**
 * Whether an accessibilityState attribute is written as an object literal with
 * a `checked` key, so a switch's value reaches screen readers. A variable is
 * not followed and does not count, and neither does an object with a spread,
 * which could override `checked`.
 */
function carriesChecked(attr: any, sf: any): boolean {
  const e = attr?.initializer?.expression;
  if (!e || !ts.isObjectLiteralExpression(e)) return false;
  if (e.properties.some((p: any) => ts.isSpreadAssignment(p))) return false;
  return e.properties.some(
    (p: any) =>
      (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) &&
      p.name.getText(sf) === 'checked'
  );
}

/**
 * Whether an element is always hidden from VoiceOver (accessibilityElementsHidden
 * written bare or as {true}; a variable could render false) and from TalkBack
 * (importantForAccessibility "no" or "no-hide-descendants", as a string
 * literal).
 */
function hiddenOnBothPlatforms(opening: any, sf: any): boolean {
  const ios = findAttr(opening, sf, 'accessibilityElementsHidden');
  if (!ios) return false;
  if (
    ios.initializer &&
    !(
      ts.isJsxExpression(ios.initializer) &&
      ios.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword
    )
  ) {
    return false;
  }
  let v = findAttr(opening, sf, 'importantForAccessibility')?.initializer;
  if (v && ts.isJsxExpression(v)) v = v.expression;
  return Boolean(
    v &&
    (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) &&
    (v.text === 'no' || v.text === 'no-hide-descendants')
  );
}

function openingOf(n: any): any {
  if (ts.isJsxElement(n)) return n.openingElement;
  if (ts.isJsxSelfClosingElement(n)) return n;
  return null;
}

interface Counts {
  icons: number;
  texts: number;
  other: number;
}

const ZERO: Counts = { icons: 0, texts: 0, other: 0 };

/**
 * Counts are clamped to the precision the icon-only test needs (icons > 0,
 * texts === 0, other <= 1), so a touchable has at most 2 x 2 x 3 distinct
 * variants however many conditional children it has, and every render is
 * evaluated exactly.
 */
function clamp(c: Counts): Counts {
  return {
    icons: Math.min(c.icons, 1),
    texts: Math.min(c.texts, 1),
    other: Math.min(c.other, 2),
  };
}

function isTextLiteral(e: any): boolean {
  return Boolean(
    e &&
    (ts.isStringLiteral(e) ||
      ts.isNoSubstitutionTemplateLiteral(e) ||
      ts.isTemplateExpression(e))
  );
}

/**
 * What node `c` itself contributes, not counting its descendants. A string in
 * a JSX expression counts as text only in child position (see variantsOf), so
 * a string attribute such as testID={`row-${id}`} names nothing.
 */
function ownCounts(c: any, sf: any): Counts {
  const counts = { ...ZERO };
  if (ts.isJsxText(c) && c.getText(sf).trim()) counts.texts++;
  if (ts.isJsxSelfClosingElement(c) || ts.isJsxOpeningElement(c)) {
    const t = c.tagName.getText(sf);
    if (ICON.test(t)) counts.icons++;
    else if (/Text$/.test(t)) counts.texts++;
    else if (!/^(View|Animated\.View)$/.test(t)) counts.other++;
  }
  return counts;
}

function dedupe(list: Counts[]): Counts[] {
  const seen = new Map<string, Counts>();
  for (const v of list) {
    const c = clamp(v);
    seen.set(`${c.icons},${c.texts},${c.other}`, c);
  }
  return [...seen.values()];
}

function product(a: Counts[], b: Counts[]): Counts[] {
  const out: Counts[] = [];
  for (const x of a) {
    for (const y of b) {
      out.push({
        icons: x.icons + y.icons,
        texts: x.texts + y.texts,
        other: x.other + y.other,
      });
    }
  }
  return dedupe(out);
}

/**
 * The counts of each possible render of `n`'s subtree. A JSX expression child
 * `{cond ? A : B}` renders A in one variant and B in another, `{cond && A}`
 * renders A or nothing (recursively, so nested conditionals branch too), and
 * a string or template literal there is text; `||` and `??` are treated as
 * always rendering both sides. Sibling children combine as a cartesian
 * product, independently: `{busy && <ActivityIndicator />}{busy && <Text />}`
 * is flagged although its spinner-only render cannot happen, so give such a
 * touchable a label rather than reading the failure as a classifier bug.
 */
function variantsOf(n: any, sf: any): Counts[] {
  const exprVariants = (e: any): Counts[] => {
    if (ts.isParenthesizedExpression(e)) return exprVariants(e.expression);
    if (ts.isConditionalExpression(e)) {
      return product(
        walk(e.condition),
        dedupe([...exprVariants(e.whenTrue), ...exprVariants(e.whenFalse)])
      );
    }
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      return product(walk(e.left), dedupe([...exprVariants(e.right), ZERO]));
    }
    if (isTextLiteral(e)) return product(walk(e), [{ ...ZERO, texts: 1 }]);
    return walk(e);
  };
  const walk = (c: any): Counts[] => {
    let acc = [ownCounts(c, sf)];
    ts.forEachChild(c, (child: any) => {
      const isJsxChild =
        ts.isJsxExpression(child) &&
        child.expression &&
        (ts.isJsxElement(c) || ts.isJsxFragment(c));
      acc = product(
        acc,
        isJsxChild ? exprVariants(child.expression) : walk(child)
      );
    });
    return acc;
  };
  return walk(n);
}

/**
 * Whether touchable element `n` can render as icon-only (Ionicons /
 * ActivityIndicator, optionally wrapped in View / Animated.View) with no Text,
 * no string child and no other element, in any variant.
 */
function canRenderIconOnly(n: any, sf: any): boolean {
  // `other` counts the touchable's own opening element, hence <= 1.
  return variantsOf(n, sf).some(
    (v) => v.icons > 0 && v.texts === 0 && v.other <= 1
  );
}

interface Scan {
  files: number;
  touchables: number;
  unlabelledIconOnly: string[];
  nestedLabelSwallowed: string[];
}

function emptyScan(): Scan {
  return {
    files: 0,
    touchables: 0,
    unlabelledIconOnly: [],
    nestedLabelSwallowed: [],
  };
}

/** Classifies every touchable in one source file, adding to `result`. */
function scanSource(
  fileName: string,
  source: string,
  result: Scan = emptyScan()
): Scan {
  result.files++;
  const sf = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const where = (n: any): string => {
    const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf));
    return `${fileName}:${line + 1}`;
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
      if (
        !attrs.includes('accessibilityLabel') &&
        !attrs.includes('...') &&
        canRenderIconOnly(n, sf)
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

      if (!notAccessible) {
        // A spread supplies neither: an outer must write both out.
        const outerLabel = attrs.includes('accessibilityLabel');
        const outerChecked = carriesChecked(
          findAttr(n.openingElement, sf, 'accessibilityState'),
          sf
        );
        let swallows = false;
        // `underHidden`: inside a subtree an ancestor hides with
        // accessibilityElementsHidden. That adds nothing to the outer label,
        // so nested touchables and text fields there are skipped, but it
        // does not hide a Switch from TalkBack, so Switches are still checked.
        const nested = (c: any, underHidden: boolean): void => {
          const o = openingOf(c);
          let hiddenBelow = underHidden;
          if (o) {
            const tag = o.tagName.getText(sf);
            // Hiding the Switch is part of its rule, not an exemption from it.
            if (tag === 'Switch' || tag === 'ThemedSwitch') {
              if (!outerLabel || !outerChecked || !hiddenOnBothPlatforms(o, sf))
                swallows = true;
              return;
            }
            const hidden = findAttr(o, sf, 'accessibilityElementsHidden');
            if (hidden && !isLiteralFalse(hidden)) hiddenBelow = true;
            if (hiddenBelow) {
              // Nothing else in a hidden subtree counts.
            } else if (tag === 'TextInput') {
              swallows = true;
            } else if (
              TOUCH.test(tag) &&
              findAttr(o, sf, 'accessibilityLabel') &&
              !outerLabel
            ) {
              swallows = true;
            }
          }
          ts.forEachChild(c, (child: any) => nested(child, hiddenBelow));
        };
        n.children.forEach((child: any) => nested(child, false));
        if (swallows) result.nestedLabelSwallowed.push(where(n));
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return result;
}

function scan(): Scan {
  const result = emptyScan();
  for (const file of listTsxFiles(SRC_DIR).sort()) {
    scanSource(
      path.relative(REPO_ROOT, file),
      fs.readFileSync(file, 'utf8'),
      result
    );
  }
  return result;
}

describe('icon-only touchable classifier', () => {
  const flagged = (jsx: string): string[] =>
    scanSource('fixture.tsx', `const x = (\n${jsx}\n);`).unlabelledIconOnly;

  it('flags a spinner / Text ternary with no label', () => {
    expect(
      flagged(`<TouchableOpacity onPress={save}>
  {busy ? <ActivityIndicator /> : <Text>Save</Text>}
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('passes the same ternary with an accessibilityLabel', () => {
    expect(
      flagged(`<TouchableOpacity onPress={save} accessibilityLabel="Save">
  {busy ? <ActivityIndicator /> : <Text>Save</Text>}
</TouchableOpacity>`)
    ).toEqual([]);
  });

  it('flags complementary && children with no label', () => {
    expect(
      flagged(`<TouchableOpacity onPress={save}>
  {busy && <ActivityIndicator />}
  {!busy && <Text>Save</Text>}
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('passes an icon beside Text', () => {
    expect(
      flagged(`<TouchableOpacity onPress={save}>
  <Ionicons name="save" />
  <Text>Save</Text>
</TouchableOpacity>`)
    ).toEqual([]);
  });

  it('flags a nested ternary that can render only a spinner', () => {
    expect(
      flagged(`<Pressable onPress={save}>
  {done ? (
    <Text>Done</Text>
  ) : busy ? (
    <View>
      <ActivityIndicator />
    </View>
  ) : (
    <Text>Save</Text>
  )}
</Pressable>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('passes an always-text button with an optional icon', () => {
    expect(
      flagged(`<TouchableOpacity onPress={save}>
  {saved && <Ionicons name="checkmark" />}
  <Text>Save</Text>
</TouchableOpacity>`)
    ).toEqual([]);
  });

  it('still finds the spinner-only render among many optional children', () => {
    const icons = Array.from(
      { length: 70 },
      (_, i) => `  {a${i} && <Ionicons name="i${i}" />}`
    ).join('\n');
    // Counting every branch at once would see the Text and pass this.
    expect(
      flagged(`<TouchableOpacity onPress={save}>
  {busy ? <ActivityIndicator /> : <Text>Save</Text>}
${icons}
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('counts a string branch as text', () => {
    // Bare strings, not wrapped in Text: only the string counting names them.
    // The busy branch carries the literal kind under test.
    for (const busyText of [`'Saving'`, '`Saving`', '`Saving ${n}`']) {
      expect(
        flagged(`<TouchableOpacity onPress={save}>
  {busy ? ${busyText} : 'Save'}
  {busy && <ActivityIndicator />}
</TouchableOpacity>`)
      ).toEqual([]);
    }
  });

  it('does not count a string attribute as a name', () => {
    expect(
      flagged(`<TouchableOpacity testID={\`row-\${id}\`} onPress={open}>
  <Ionicons name="open" />
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('exempts a handler-less spinner touchable only with accessible={false}', () => {
    const body = `{busy ? <ActivityIndicator /> : <Text>Idle</Text>}`;
    expect(
      flagged(`<TouchableOpacity accessible={false}>${body}</TouchableOpacity>`)
    ).toEqual([]);
    expect(flagged(`<TouchableOpacity>${body}</TouchableOpacity>`)).toEqual([
      'fixture.tsx:2',
    ]);
  });
});

describe('nested control classifier', () => {
  const swallowed = (jsx: string): string[] =>
    scanSource('fixture.tsx', `const x = (\n${jsx}\n);`).nestedLabelSwallowed;

  it('flags an unlabelled accessible touchable wrapping a Switch', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={toggle}>
  <Text>Share</Text>
  <Switch value={on} onValueChange={toggle} />
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('flags an unlabelled accessible touchable wrapping a ThemedSwitch', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={toggle}>
  <Text>Share</Text>
  <ThemedSwitch value={on} onValueChange={toggle} />
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('flags a labelled touchable with no accessibilityState wrapping a Switch', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={toggle} accessibilityLabel="Share">
  <Switch value={on} onValueChange={toggle} />
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  const row = (state: string, switchProps: string): string =>
    `<TouchableOpacity
  onPress={toggle}
  accessibilityLabel="Share"
  accessibilityState={${state}}
>
  <Switch value={on} onValueChange={toggle} ${switchProps} />
</TouchableOpacity>`;
  const HIDDEN =
    'accessibilityElementsHidden importantForAccessibility="no-hide-descendants"';

  it('passes a labelled, checked touchable wrapping a Switch hidden on both platforms', () => {
    expect(swallowed(row('{ checked: on }', HIDDEN))).toEqual([]);
    expect(swallowed(row('{ checked }', HIDDEN))).toEqual([]);
    expect(
      swallowed(
        row(
          '{ checked: on }',
          `accessibilityElementsHidden={true} importantForAccessibility={'no'}`
        )
      )
    ).toEqual([]);
  });

  it('flags a labelled, checked touchable whose Switch stays exposed', () => {
    expect(swallowed(row('{ checked: on }', ''))).toEqual(['fixture.tsx:2']);
  });

  it('flags a Switch hidden from VoiceOver only, which TalkBack still focuses', () => {
    expect(
      swallowed(row('{ checked: on }', 'accessibilityElementsHidden'))
    ).toEqual(['fixture.tsx:2']);
  });

  it('flags a Switch hidden from TalkBack only', () => {
    expect(
      swallowed(
        row(
          '{ checked: on }',
          'importantForAccessibility="no-hide-descendants"'
        )
      )
    ).toEqual(['fixture.tsx:2']);
  });

  it('flags an accessibilityState that does not carry checked', () => {
    expect(swallowed(row('{ disabled }', HIDDEN))).toEqual(['fixture.tsx:2']);
    expect(swallowed(row('state', HIDDEN))).toEqual(['fixture.tsx:2']);
    expect(swallowed(row('{ ...state }', HIDDEN))).toEqual(['fixture.tsx:2']);
    // A trailing spread can override checked.
    expect(swallowed(row('{ checked: on, ...rest }', HIDDEN))).toEqual([
      'fixture.tsx:2',
    ]);
  });

  it('flags a Switch whose accessibilityElementsHidden is a value that can be false', () => {
    expect(
      swallowed(
        row(
          '{ checked: on }',
          'accessibilityElementsHidden={collapsed} importantForAccessibility="no-hide-descendants"'
        )
      )
    ).toEqual(['fixture.tsx:2']);
  });

  it('flags a labelled touchable wrapping a TextInput', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={focus} accessibilityLabel="Amount">
  <TextInput value={amount} onChangeText={setAmount} />
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('passes accessible={false} wrapping a TextInput or a Switch', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={focus} accessible={false}>
  <TextInput value={amount} onChangeText={setAmount} />
</TouchableOpacity>`)
    ).toEqual([]);
    expect(
      swallowed(`<TouchableOpacity onPress={toggle} accessible={false}>
  <Switch value={on} onValueChange={toggle} />
</TouchableOpacity>`)
    ).toEqual([]);
  });

  it('flags an unlabelled touchable wrapping a hidden Switch, whose value then reaches no screen reader', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={toggle}>
  <Text>Share</Text>
  <Switch value={on} onValueChange={toggle} ${HIDDEN} />
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('flags a checked row with a hidden Switch but no accessibilityLabel', () => {
    // checked and hiding are satisfied, so only the label rule can flag it.
    expect(
      swallowed(`<TouchableOpacity onPress={toggle} accessibilityState={{ checked: on }}>
  <Text>Share</Text>
  <Switch value={on} onValueChange={toggle} ${HIDDEN} />
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('still checks a Switch under an ancestor hidden only from VoiceOver', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={toggle}>
  <Text>Share</Text>
  <View accessibilityElementsHidden>
    <Switch value={on} onValueChange={toggle} />
  </View>
</TouchableOpacity>`)
    ).toEqual(['fixture.tsx:2']);
  });

  it('still skips a labelled touchable under a hidden ancestor', () => {
    expect(
      swallowed(`<TouchableOpacity onPress={open}>
  <Text>Row</Text>
  <View accessibilityElementsHidden>
    <TouchableOpacity onPress={remove} accessibilityLabel="Remove" />
  </View>
</TouchableOpacity>`)
    ).toEqual([]);
  });
});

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
