import { DarkTheme, DefaultTheme } from '@react-navigation/native';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import ts from 'typescript';
import { darkTheme, lightTheme } from '@/constants/themes';
import { buildNavigationTheme } from '../navigationTheme';

it.each([
  { theme: darkTheme, dark: true, fonts: DarkTheme.fonts },
  { theme: lightTheme, dark: false, fonts: DefaultTheme.fonts },
])(
  'uses wallet colors and navigation fonts in $theme.mode mode',
  ({ theme, dark, fonts }) => {
    const { primary, background, card, text, border, error } = theme.colors;
    const navigationTheme = buildNavigationTheme(theme);

    expect(navigationTheme.dark).toBe(dark);
    expect(navigationTheme.colors).toMatchObject({
      primary,
      background,
      card,
      text,
      border,
      notification: error,
    });
    expect(navigationTheme.fonts).toEqual(fonts);
  }
);

it('keeps the default light background out of dark mode tab fades', () => {
  expect(buildNavigationTheme(darkTheme).colors.background).not.toBe(
    DefaultTheme.colors.background
  );
});

it('passes a theme to NavigationContainer', () => {
  const source = ts.createSourceFile(
    'AppNavigator.tsx',
    readFileSync(resolve(__dirname, '../AppNavigator.tsx'), 'utf8'),
    ts.ScriptTarget.Latest
  );
  const visit = (node: ts.Node): boolean | undefined => {
    if (
      ts.isJsxOpeningElement(node) &&
      node.tagName.getText(source) === 'NavigationContainer'
    ) {
      return node.attributes.properties.some(
        (attr) =>
          ts.isJsxAttribute(attr) && attr.name.getText(source) === 'theme'
      );
    }
    return ts.forEachChild(node, visit);
  };
  expect(visit(source)).toBe(true);
});
