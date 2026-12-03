/**
 * The Falcon native module and its WASM test backend are pinned exactly, and
 * the native module shares the app's single react-native-nitro-modules.
 *
 * react-native-falcon 1.0.0-canary.1 declares a peer range on
 * react-native-nitro-modules that excludes the app's version. The
 * package.json override makes it resolve the root copy, so the app keeps one
 * Nitro runtime; this suite pins the override and the lockfile result (the
 * urlPolyfillSingleCopy pattern).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

const ROOT = resolve(__dirname, '../../../../..');

type LockEntry = { version?: string; dev?: boolean };

const lock = JSON.parse(
  readFileSync(resolve(ROOT, 'package-lock.json'), 'utf8')
) as { version: string; packages: Record<string, LockEntry> };

const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as {
  version: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  overrides?: Record<string, Record<string, string> | string>;
};

describe('Falcon dependency pins', () => {
  it('pins react-native-falcon and falcon-wasm exactly', () => {
    expect(pkg.dependencies['@algorandfoundation/react-native-falcon']).toBe(
      '1.0.0-canary.1'
    );
    expect(pkg.devDependencies['@algorandfoundation/falcon-wasm']).toBe(
      '1.0.1'
    );
    expect(pkg.dependencies['@algorandfoundation/falcon-wasm']).toBeUndefined();
  });

  it('overrides react-native-falcon to the root react-native-nitro-modules', () => {
    expect(pkg.overrides?.['@algorandfoundation/react-native-falcon']).toEqual({
      'react-native-nitro-modules': '$react-native-nitro-modules',
    });
  });

  it('package-lock.json has one react-native-nitro-modules, the root version', () => {
    const copies = Object.keys(lock.packages).filter((key) =>
      key.endsWith('node_modules/react-native-nitro-modules')
    );
    expect(copies).toEqual(['node_modules/react-native-nitro-modules']);
    expect(lock.packages[copies[0]].version).toBe(
      pkg.dependencies['react-native-nitro-modules']
    );
  });

  it('package-lock.json resolves the pinned Falcon packages', () => {
    const native =
      lock.packages['node_modules/@algorandfoundation/react-native-falcon'];
    const wasm = lock.packages['node_modules/@algorandfoundation/falcon-wasm'];
    expect(native?.version).toBe('1.0.0-canary.1');
    expect(native?.dev).toBeUndefined();
    expect(wasm?.version).toBe('1.0.1');
    expect(wasm?.dev).toBe(true);
  });

  it('package-lock.json carries the package.json version', () => {
    expect(lock.version).toBe(pkg.version);
    expect(lock.packages[''].version).toBe(pkg.version);
  });
});
