import { readFileSync, readdirSync } from 'fs';
import { join, relative } from 'path';

const src = join(__dirname, '..');
const allowed = new Set([
  'components/common/CoastBackdrop.tsx',
  'components/common/NFTBackground.tsx',
  'hooks/useContentWidth.ts',
]);

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__') continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.tsx?$/.test(path)) yield path;
  }
}

it('keeps window width reads in the full-bleed backdrop and content width hook', () => {
  const direct =
    /(?:Dimensions\.get\(\s*['"]window['"]\s*\)|useWindowDimensions\(\s*\))\s*\.width\b/;
  const destructured =
    /\{[^{}]*\bwidth\b[^{}]*\}\s*=\s*(?:Dimensions\.get|useWindowDimensions)\s*\(/;
  const violations = [];
  for (const file of sources(src)) {
    const name = relative(src, file);
    if (allowed.has(name)) continue;
    const source = readFileSync(file, 'utf8');
    if (direct.test(source) || destructured.test(source)) violations.push(name);
  }
  expect(violations).toEqual([]);
});
