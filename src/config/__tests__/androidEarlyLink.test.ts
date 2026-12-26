/**
 * Guard for plugins/withAndroidEarlyLink.js, which edits the generated
 * MainActivity.kt twice: onNewIntent keeps a link that arrives before the app
 * has loaded, for Linking.getInitialURL(), and onCreate drops an old link when
 * Android recreates the activity.
 *
 * It runs the plugin on the MainActivity.kt of the installed Expo template. No
 * unit test can run the Kotlin.
 */

import { execFileSync } from 'child_process';

type Language = 'kt' | 'java';
type Config = { modResults: { language: Language; contents: string } };
type Plugin = (config: unknown) => {
  mods: { android: { mainActivity: (config: unknown) => Promise<Config> } };
};
// require() keeps tsc from needing declaration files for the root-level CJS
// config plugin and app.config.js.
const plugin = require('../../../plugins/withAndroidEarlyLink.js') as Plugin;
const splashPlugin = require('expo-splash-screen/app.plugin.js').default as (
  config: unknown,
  props: unknown
) => unknown;
const appConfig = require('../../../app.config.js').default as {
  expo: { plugins: unknown[] };
};

const template = execFileSync(
  'tar',
  [
    '-xzOf',
    require.resolve('expo/template.tgz'),
    'package/android/app/src/main/java/com/helloworld/MainActivity.kt',
  ],
  { encoding: 'utf8' }
);

const CLASS_LINE = 'class MainActivity : ReactActivity() {\n';
const IMPORT = 'import android.content.Intent\n';
const METHOD = `  // Keep a link that arrives before the app has loaded. Android can end the app
  // in the background and bring this activity back for a link. React Native
  // drops the link then, and Linking.getInitialURL() would not find it.
  override fun onNewIntent(intent: Intent) {
    if (intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(intent)
    }
    super.onNewIntent(intent)
  }

`;
const CREATE_LINE = '  override fun onCreate(savedInstanceState: Bundle?) {\n';
const DROP_OLD_LINK = `    // Do not open an old link again. Android gives a recreated activity the
    // intent that first started it. A new link comes through onNewIntent.
    val reopened = savedInstanceState != null ||
      (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (reopened && intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(Intent(intent).setAction(Intent.ACTION_MAIN).setData(null))
    }

`;

const app = () => ({
  name: 'app',
  slug: 'app',
  _internal: { projectRoot: process.cwd() },
});
const withSplash = (config: unknown) =>
  splashPlugin(config, { image: './assets/splash-light.png' });

/** MainActivity after the mods of `config` ran on `contents`. */
async function run(
  contents: string,
  config: unknown = plugin(app()),
  language: Language = 'kt'
): Promise<string> {
  const { mods } = config as ReturnType<Plugin>;
  const { modResults } = await mods.android.mainActivity({
    ...app(),
    modRequest: {},
    modResults: { language, contents },
  });
  return modResults.contents;
}

const countOf = (text: string, part: string) => text.split(part).length - 1;

/** Each edit is there once; the second is the first code in onCreate. */
const expectBothEdits = (patched: string) => {
  expect(countOf(patched, IMPORT)).toBe(1);
  expect(countOf(patched, CLASS_LINE + METHOD)).toBe(1);
  expect(countOf(patched, CREATE_LINE + DROP_OLD_LINK)).toBe(1);
};

describe('withAndroidEarlyLink', () => {
  it('starts from a template that does not handle onNewIntent', () => {
    // If Expo's template gains one, the plugin may no longer be needed.
    expect(template).not.toContain('onNewIntent');
    expect(countOf(template, CLASS_LINE)).toBe(1);
    expect(countOf(template, CREATE_LINE)).toBe(1);
  });

  it('adds the import and both edits, and changes nothing else', async () => {
    const patched = await run(template);
    expectBothEdits(patched);
    expect(
      patched.replace(IMPORT, '').replace(METHOD, '').replace(DROP_OLD_LINK, '')
    ).toBe(template);
  });

  it('does not import Intent a second time', async () => {
    const source = template.replace(/^import /m, `${IMPORT}import `);
    const patched = await run(source);
    expect(patched).toBe(
      source
        .replace(CLASS_LINE, CLASS_LINE + METHOD)
        .replace(CREATE_LINE, CREATE_LINE + DROP_OLD_LINK)
    );
  });

  it('changes nothing when it runs again', async () => {
    const once = await run(template);
    expect(await run(once)).toBe(once);
  });

  it('works before and after the splash screen plugin', async () => {
    const first = await run(template, withSplash(plugin(app())));
    const last = await run(template, plugin(withSplash(app()) as object));
    for (const patched of [first, last]) {
      expectBothEdits(patched);
      // The old link goes before the splash screen and React Native start.
      const steps = [
        DROP_OLD_LINK,
        'SplashScreenManager.registerOnActivity(this)',
        'super.onCreate(null)',
      ].map((step) => patched.indexOf(step));
      expect(steps).not.toContain(-1);
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
      // A second prebuild without --clean starts from this file.
      expect(await run(patched, plugin(withSplash(app())))).toBe(patched);
    }
  });

  it('throws when MainActivity already has another onNewIntent', async () => {
    const other = '  override fun onNewIntent(intent: Intent) {}\n\n';
    await expect(
      run(template.replace(CLASS_LINE, CLASS_LINE + other))
    ).rejects.toThrow(/already has an onNewIntent/);
    const patched = await run(template);
    await expect(
      run(patched.replace(CLASS_LINE, CLASS_LINE + other))
    ).rejects.toThrow(/already has an onNewIntent/);
  });

  it.each([
    ['no', template.replace(CLASS_LINE, 'class MainActivity : Other() {\n')],
    ['a second', `${template}\n${CLASS_LINE}}\n`],
  ])('throws when there is %s matching class line', async (_name, source) => {
    await expect(run(source)).rejects.toThrow(/class line once.*found [02]/);
  });

  it.each([
    ['no', template.replace(CREATE_LINE, CREATE_LINE.replace('?', ''))],
    [
      'a second',
      `${template}\nclass Other : Activity() {\n${CREATE_LINE}  }\n}\n`,
    ],
  ])(
    'throws when there is %s matching onCreate line',
    async (_name, source) => {
      await expect(run(source)).rejects.toThrow(
        /onCreate line once.*found [02]/
      );
    }
  );

  it('throws when there is no import to put its own next to', async () => {
    await expect(run(template.replace(/^import .*\n/gm, ''))).rejects.toThrow(
      /no import/
    );
  });

  it.each([
    ['setIntent', '      setIntent(intent)\n'],
    ['the import', IMPORT],
    ['onNewIntent edit', METHOD],
    ['onCreate edit', DROP_OLD_LINK],
    ['saved state check', 'savedInstanceState != null ||'],
  ])(
    'throws when only part of its edit is there: no %s',
    async (_name, part) => {
      const patched = await run(template);
      expect(countOf(patched, part)).toBe(1);
      await expect(run(patched.replace(part, ''))).rejects.toThrow(
        /only part of the edit.*prebuild --clean/
      );
    }
  );

  it('throws when MainActivity is not Kotlin', async () => {
    await expect(run(template, plugin(app()), 'java')).rejects.toThrow(
      /Kotlin/
    );
  });

  it('is registered in app.config.js', () => {
    expect(appConfig.expo.plugins).toContain(plugin);
  });
});
