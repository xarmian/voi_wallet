/**
 * Every package.json script that runs a local EAS build sets
 * EXPO_PUBLIC_USE_RN_FETCH=1 itself.
 *
 * `eas build --local` computes the project fingerprint on the host before the
 * build starts, and that loads metro.config.js, whose guard
 * (metro.rnFetchGuard.js) throws without the flag. At that step EAS reads
 * neither .env nor the eas.json profile env (which applies only inside the
 * build), so a script run from a plain shell stops at the fingerprint unless
 * it sets the flag on its own command line.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

const ROOT = resolve(__dirname, '../../..');
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};

const localEasBuilds = Object.entries(pkg.scripts).filter(
  ([, command]) =>
    /\beas\s+build\b/.test(command) && /(^|\s)--local(\s|$)/.test(command)
);

describe('local EAS build scripts', () => {
  it('finds the local build scripts', () => {
    expect(localEasBuilds.map(([name]) => name).sort()).toEqual([
      'build:android:dev',
      'build:android:preview',
      'build:android:production',
    ]);
  });

  it.each(localEasBuilds)(
    '%s sets EXPO_PUBLIC_USE_RN_FETCH=1',
    (_, command) => {
      // An environment assignment on the script's own command line, before
      // `eas build`, so it reaches the host-side fingerprint step.
      const easAt = command.search(/\beas\s+build\b/);
      const prefix = command.slice(0, easAt);
      expect(prefix).toMatch(/(^|\s)EXPO_PUBLIC_USE_RN_FETCH=1\s/);
    }
  );
});
