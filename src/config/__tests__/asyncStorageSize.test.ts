/**
 * Guard for plugins/withAsyncStorageSize.js, which raises the size limit of
 * AsyncStorage's Android database. It proves that the property is set once, that
 * the pinned AsyncStorage still reads it, and that the plugin is registered. No
 * unit test can show that a build uses it.
 */

import * as fs from 'fs';
import * as path from 'path';

type Item = { type: string; key?: string; value?: string };
type Config = { modResults: Item[] };
// require() keeps tsc from needing declaration files for the root-level CJS
// config plugin and app.config.js.
const plugin = require('../../../plugins/withAsyncStorageSize.js') as (
  config: unknown
) => {
  mods: {
    android: { gradleProperties: (config: unknown) => Promise<Config> };
  };
};
const appConfig = require('../../../app.config.js').default as {
  expo: { plugins: unknown[] };
};

const KEY = 'AsyncStorage_db_size_in_MB';
const other = { type: 'property', key: 'newArchEnabled', value: 'true' };
const size = { type: 'property', key: KEY, value: '20' };

/** The lines of gradle.properties after the plugin ran on `lines`. */
async function run(lines: Item[]): Promise<Item[]> {
  const { mods } = plugin({ name: 'app', slug: 'app' });
  const { modResults } = await mods.android.gradleProperties({
    name: 'app',
    slug: 'app',
    modRequest: {},
    modResults: lines,
  });
  return modResults;
}

it('sets the size once and keeps the other properties', async () => {
  expect(await run([other])).toEqual([other, size]);
});

it('replaces a size that is already there', async () => {
  const lines = [{ ...size, value: '6' }, other, { ...size, value: '10' }];
  expect(await run(lines)).toEqual([other, size]);
});

it('changes nothing when it runs again', async () => {
  const once = await run([{ type: 'comment', value: KEY }, other]);
  expect(await run(once)).toEqual(once);
});

it('sets a property that the installed AsyncStorage reads', () => {
  const gradle = fs.readFileSync(
    path.join(
      path.dirname(
        require.resolve('@react-native-async-storage/async-storage/package.json')
      ),
      'android/config.gradle'
    ),
    'utf8'
  );
  expect(gradle).toContain(`getPropertyOfDefault('${KEY}', null)`);
  expect(gradle).toMatch(/databaseSizeMB\s*: getDatabaseSize\(\)/);
});

it('is registered in app.config.js', () => {
  expect(appConfig.expo.plugins).toContain(plugin);
});
