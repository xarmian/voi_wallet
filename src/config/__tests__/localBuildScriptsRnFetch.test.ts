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

// The words before `eas build` must all be environment assignments on that one
// command (a value may be a $(...) substitution), so a separator such as `;`
// or `&&` can't attach the flag to a different command.
const ASSIGNMENT = String.raw`[A-Za-z_][A-Za-z0-9_]*=(?:\$\([^()]*\)|[^\s;&|()]+)`;
const ASSIGNMENTS_ONLY = new RegExp(`^(?:\\s*${ASSIGNMENT})*\\s*$`);

function setsFlagForEasBuild(command: string): boolean {
  const easAt = command.search(/\beas\s+build\b/);
  if (easAt < 0) return false;
  const prefix = command.slice(0, easAt);
  return (
    ASSIGNMENTS_ONLY.test(prefix) &&
    /(^|\s)EXPO_PUBLIC_USE_RN_FETCH=1\s/.test(prefix)
  );
}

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
      // An environment assignment on the `eas build` command itself, so it
      // reaches the host-side fingerprint step.
      expect(setsFlagForEasBuild(command)).toBe(true);
    }
  );

  it.each([
    ['no flag', 'eas build --local'],
    ['flag 0', 'EXPO_PUBLIC_USE_RN_FETCH=0 eas build --local'],
    [
      'flag on another command',
      'EXPO_PUBLIC_USE_RN_FETCH=1 echo ok; eas build --local',
    ],
    ['flag before &&', 'EXPO_PUBLIC_USE_RN_FETCH=1 true && eas build --local'],
    ['flag after eas build', 'eas build --local EXPO_PUBLIC_USE_RN_FETCH=1 '],
  ])('rejects %s', (_, command) => {
    expect(setsFlagForEasBuild(command)).toBe(false);
  });

  it('accepts the flag beside a $(...) assignment', () => {
    expect(
      setsFlagForEasBuild(
        'EXPO_PUBLIC_USE_RN_FETCH=1 G=$(base64 -i ./g.json) eas build --local'
      )
    ).toBe(true);
  });
});
