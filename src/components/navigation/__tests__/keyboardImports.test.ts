import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

it('keeps Android window resizing under system control', () => {
  const src = join(__dirname, '../../..');
  const hook = 'useAnimated' + 'Keyboard';
  const offenders = readdirSync(src, {
    recursive: true,
    encoding: 'utf8',
  }).filter(
    (file) =>
      /\.[cm]?[jt]sx?$/.test(file) &&
      readFileSync(join(src, file), 'utf8').includes(hook)
  );
  expect(offenders).toEqual([]);
});
