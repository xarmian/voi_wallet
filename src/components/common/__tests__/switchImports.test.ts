import { readdirSync, readFileSync } from 'fs';
import { join, sep } from 'path';

it('limits native Switch imports to ThemedSwitch', () => {
  const src = join(__dirname, '../../..');
  const nativeSwitch =
    /import\s+(?:\w+\s*,\s*)?\{[^}]*\bSwitch\b[^}]*\}\s*from\s*['"]react-native['"]/;
  const offenders = readdirSync(src, {
    recursive: true,
    encoding: 'utf8',
  }).filter(
    (file) =>
      /\.[jt]sx?$/.test(file) &&
      !file.split(sep).includes('__tests__') &&
      !/\.test\.[jt]sx?$/.test(file) &&
      file !== join('components', 'common', 'ThemedSwitch.tsx') &&
      nativeSwitch.test(readFileSync(join(src, file), 'utf8'))
  );
  expect(offenders).toEqual([]);
});
