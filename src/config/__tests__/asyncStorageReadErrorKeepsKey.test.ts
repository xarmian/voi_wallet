/**
 * Guard for plugins/withAsyncStorageReadErrorKeepsKey.js.
 *
 * Bug: on iOS, AsyncStorage keeps a value over 1024 characters in its own file
 * and names only the key in manifest.json. When that file exists but cannot be
 * read, _getValueForKey still removes the key from the in-memory manifest.
 * Later reads return null with no error, and the next manifest save makes the
 * loss permanent although the file is intact. The plugin patches
 * RNCAsyncStorage.mm so the key is removed only when the file does not exist.
 *
 * This reads source text: no unit test can run the Objective-C. It proves (a)
 * the patch applies to the REAL pinned AsyncStorage file, (b) it is idempotent,
 * (c) it fails loudly on a changed file or version instead of doing nothing,
 * (d) it is registered, (e) the pod is compiled from source, so the patch is
 * what ships.
 *
 * The patch writes into a temp COPY of the package, never into node_modules,
 * which worktrees can share.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// require() keeps tsc from needing declaration files for the root-level CJS
// config plugin and app.config.js.
const plugin =
  require('../../../plugins/withAsyncStorageReadErrorKeepsKey.js') as {
    (config: unknown): { mods?: Record<string, Record<string, unknown>> };
    patchSource: (source: string) => string;
    patchAsyncStorage: (packageDir: string) => string;
    EXPECTED_VERSION: string;
    READ_ANCHOR: string;
    READ_REPLACEMENT: string;
  };
const appConfig = require('../../../app.config.js').default as {
  expo: { plugins: unknown[] };
};

const SOURCE_REL = 'ios/RNCAsyncStorage.mm';
const MARKER =
  'a read error means the file is there but unreadable, so keep the key';
const UPSTREAM_SHA256 =
  'd6572b20a7e3405db4ceb43b39c28e4d2f3fef65ea7e5ffeea30e06651865c8d';
const PATCHED_SHA256 =
  '1bf44b9dcaf41fde7cb720bc5ff57f7b9c2c51afae8065734611edbb433ddf44';

const realPackageDir = path.dirname(
  require.resolve('@react-native-async-storage/async-storage/package.json')
);

// An iOS prebuild leaves the installed file patched. Undo the edit in memory so
// the suite gives the same answer before and after one; the golden hash below
// proves the result is upstream's file.
const original = fs
  .readFileSync(path.join(realPackageDir, SOURCE_REL), 'utf8')
  .replace(plugin.READ_REPLACEMENT, () => plugin.READ_ANCHOR);

/** A throwaway, unpatched copy of the parts of AsyncStorage the plugin touches. */
const tempDirs: string[] = [];
function copyPackage(mutate?: (dir: string) => void): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'async-storage-'));
  tempDirs.push(dir);
  fs.copyFileSync(
    path.join(realPackageDir, 'package.json'),
    path.join(dir, 'package.json')
  );
  const target = path.join(dir, SOURCE_REL);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, original);
  mutate?.(dir);
  return dir;
}

/** The body of _getValueForKey:errorOut:, up to its closing brace. */
function getValueForKeyOf(source: string): string {
  const start = source.indexOf(
    '- (NSString *)_getValueForKey:(NSString *)key errorOut:'
  );
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
}

describe('withAsyncStorageReadErrorKeepsKey', () => {
  afterAll(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is written for the AsyncStorage version the app pins', () => {
    const { version } = JSON.parse(
      fs.readFileSync(path.join(realPackageDir, 'package.json'), 'utf8')
    );
    expect(version).toBe(plugin.EXPECTED_VERSION);
  });

  it('starts from an RNCAsyncStorage.mm that still has the bug', () => {
    // If upstream fixes this, this fails first and the plugin can go.
    expect(original).not.toContain(MARKER);
    // The error goes straight to the caller, and any nil value removes the key.
    expect(getValueForKeyOf(original)).toMatch(
      /value = RCTReadFile\(filePath, key, errorOut\);\n\s+if \(value\) \{\n.*\n\s+\} else \{\n(\s+\/\/.*\n)+\s+\[_manifest removeObjectForKey:key\];\n/
    );
  });

  it('removes the key from the manifest only when there was no read error', () => {
    const body = getValueForKeyOf(plugin.patchSource(original));
    expect(body).toMatch(
      /NSDictionary \*readError = nil;\n\s+value = RCTReadFile\(filePath, key, &readError\);/
    );
    expect(body).toMatch(
      /if \(value\) \{\n.*\n\s+\} else if \(!readError\) \{\n(\s+\/\/.*\n)+\s+\[_manifest removeObjectForKey:key\];\n\s+\}/
    );
    // That is the only removal in the function.
    expect(body.split('removeObjectForKey')).toHaveLength(2);
  });

  it('still hands the read error to a caller that asked for it', () => {
    const body = getValueForKeyOf(plugin.patchSource(original));
    // Guarded on both: a successful read leaves the out-parameter alone, as
    // upstream does, and a NULL out-parameter is never written through.
    expect(body).toMatch(
      /RCTReadFile\(filePath, key, &readError\);\n\s+if \(readError && errorOut\) \{\n\s+\*errorOut = readError;\n\s+\}/
    );
  });

  it('leaves every other line of the file unchanged', () => {
    const before = original.split('\n');
    const after = plugin.patchSource(original).split('\n');
    // Trim the common head and tail; what is left is the whole change.
    // Bounded, so two equal files fail the assertions instead of looping forever.
    const shortest = Math.min(before.length, after.length);
    let head = 0;
    while (head < shortest && before[head] === after[head]) head++;
    let tail = 0;
    while (
      tail < shortest - head &&
      before[before.length - 1 - tail] === after[after.length - 1 - tail]
    )
      tail++;
    const trimmed = (lines: string[]) =>
      lines.slice(head, lines.length - tail).map((line) => line.trim());
    const unchanged = [
      'if (value) {',
      '[RCTGetCache() setObject:value forKey:key cost:value.length];',
    ];
    expect(trimmed(before)).toEqual([
      'value = RCTReadFile(filePath, key, errorOut);',
      ...unchanged,
      '} else {',
    ]);
    expect(trimmed(after)).toEqual([
      `// ${MARKER}: the next`,
      '// manifest save would otherwise drop it for good',
      'NSDictionary *readError = nil;',
      'value = RCTReadFile(filePath, key, &readError);',
      'if (readError && errorOut) {',
      '*errorOut = readError;',
      '}',
      ...unchanged,
      '} else if (!readError) {',
    ]);
  });

  it('produces exactly the Objective-C that was reviewed', () => {
    // Golden hashes of upstream's file and of the patched result. A change to
    // either the plugin's output or upstream's file must be a reviewed change
    // (it is native code on the path of every stored value).
    const sha = (s: string) =>
      crypto.createHash('sha256').update(s).digest('hex');
    expect(sha(original)).toBe(UPSTREAM_SHA256);
    expect(sha(plugin.patchSource(original))).toBe(PATCHED_SHA256);
  });

  it('refuses a file that has the marker but not the whole current edit', () => {
    const patched = plugin.patchSource(original);
    // Fixtures are cut from the REAL patched output, not invented.
    //
    // (1) The read goes to the local error, but the removal is unguarded again.
    const removalDamaged = patched.replace(
      '} else if (!readError) {',
      '} else {'
    );
    // (2) The removal is guarded, but the error no longer reaches the caller.
    const errorDamaged = patched.replace('*errorOut = readError;', '');
    for (const damaged of [removalDamaged, errorDamaged]) {
      expect(damaged).not.toBe(patched);
      expect(damaged).toContain(MARKER);
      expect(() => plugin.patchSource(damaged)).toThrow(
        /partial or older patch/
      );
      // The way out is named in the message.
      expect(() => plugin.patchSource(damaged)).toThrow(/npm ci/);
      // On disk it is refused without a write.
      const dir = copyPackage((d) =>
        fs.writeFileSync(path.join(d, SOURCE_REL), damaged)
      );
      expect(() => plugin.patchAsyncStorage(dir)).toThrow();
      expect(fs.readFileSync(path.join(dir, SOURCE_REL), 'utf8')).toBe(damaged);
    }
    // The complete patch is still accepted unchanged.
    expect(plugin.patchSource(patched)).toBe(patched);
  });

  it('leaves no temp file beside the patched source', () => {
    const dir = copyPackage();
    const target = path.join(dir, SOURCE_REL);
    plugin.patchAsyncStorage(dir);
    // The copy really was patched (a no-op would also leave no temp file)...
    const after = fs.readFileSync(target, 'utf8');
    expect(after).not.toBe(original);
    expect(after).toContain(MARKER);
    // ...and nothing but the target is left beside it.
    expect(fs.readdirSync(path.dirname(target))).toEqual([
      'RNCAsyncStorage.mm',
    ]);
  });

  it('is idempotent', () => {
    const once = plugin.patchSource(original);
    expect(plugin.patchSource(once)).toBe(once);
    expect(once.split(MARKER)).toHaveLength(2);
  });

  it('patches a copy of the real package on disk, twice, without stacking', () => {
    const dir = copyPackage();
    const first = plugin.patchAsyncStorage(dir);
    const second = plugin.patchAsyncStorage(dir);
    expect(first).toContain(MARKER);
    expect(second).toBe(first);
    expect(fs.readFileSync(path.join(dir, SOURCE_REL), 'utf8')).toBe(first);
  });

  it('fails loudly when the file no longer has the expected shape', () => {
    expect(() => plugin.patchSource('@implementation RNCAsyncStorage')).toThrow(
      /read anchor once.*found 0.*AsyncStorage changed/
    );
    // Two matches are as ambiguous as none.
    expect(() => plugin.patchSource(original + original)).toThrow(
      /read anchor once.*found 2/
    );
    // A changed line inside the anchor is a failure and writes nothing.
    const changed = original.replace(
      'value = RCTReadFile(filePath, key, errorOut);',
      'value = RCTReadFile(filePath, key, NULL);'
    );
    expect(changed).not.toBe(original);
    const dir = copyPackage((d) =>
      fs.writeFileSync(path.join(d, SOURCE_REL), changed)
    );
    expect(() => plugin.patchAsyncStorage(dir)).toThrow(/found 0/);
    expect(fs.readFileSync(path.join(dir, SOURCE_REL), 'utf8')).toBe(changed);
  });

  it('fails loudly on a different AsyncStorage version, before touching the file', () => {
    const dir = copyPackage((d) =>
      fs.writeFileSync(
        path.join(d, 'package.json'),
        JSON.stringify({
          name: '@react-native-async-storage/async-storage',
          version: '99.0.0',
        })
      )
    );
    expect(() => plugin.patchAsyncStorage(dir)).toThrow(
      /written for AsyncStorage/
    );
    expect(fs.readFileSync(path.join(dir, SOURCE_REL), 'utf8')).toBe(original);
  });

  it('is registered in app.config.js and runs for iOS only', () => {
    expect(appConfig.expo.plugins).toContain(plugin);
    const { mods } = plugin({ name: 'app', slug: 'app' });
    expect(Object.keys(mods ?? {})).toEqual(['ios']);
    expect(mods?.ios).toHaveProperty('dangerous');
  });

  it('keeps the pod on a source build, where the patch takes effect', () => {
    // Expo can link a precompiled RNCAsyncStorage framework during pod install,
    // which would ignore the patched source without any error.
    const { expo } = require('../../../package.json') as {
      expo?: { autolinking?: { ios?: { buildFromSource?: string[] } } };
    };
    expect(expo?.autolinking?.ios?.buildFromSource).toContain(
      'RNCAsyncStorage'
    );
  });
});
