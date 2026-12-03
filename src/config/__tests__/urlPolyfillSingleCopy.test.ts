/**
 * The app installs exactly one react-native-url-polyfill: the root copy.
 *
 * src/utils/polyfills.ts installs the root react-native-url-polyfill at
 * startup. @walletconnect/react-native-compat pins an older version exactly
 * and its index.js imports `react-native-url-polyfill/auto`. If npm nests that
 * older copy under compat, loading WalletConnect re-installs the older URL /
 * URLSearchParams globals over the app's polyfill. The package.json override
 * makes compat resolve the root copy; this suite pins both the override and
 * the single entry in package-lock.json.
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';

const ROOT = resolve(__dirname, '../../..');

const lock = JSON.parse(
  readFileSync(resolve(ROOT, 'package-lock.json'), 'utf8')
) as { packages: Record<string, unknown> };

const pkg = JSON.parse(
  readFileSync(resolve(ROOT, 'package.json'), 'utf8')
) as { overrides?: Record<string, Record<string, string> | string> };

describe('react-native-url-polyfill single copy', () => {
  it('package-lock.json has only the root react-native-url-polyfill', () => {
    const copies = Object.keys(lock.packages).filter((key) =>
      key.endsWith('node_modules/react-native-url-polyfill')
    );
    expect(copies).toEqual(['node_modules/react-native-url-polyfill']);
  });

  it('package.json overrides compat to the root react-native-url-polyfill', () => {
    expect(pkg.overrides?.['@walletconnect/react-native-compat']).toEqual({
      'react-native-url-polyfill': '$react-native-url-polyfill',
    });
  });
});
