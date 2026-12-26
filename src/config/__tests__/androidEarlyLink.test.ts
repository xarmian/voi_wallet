/**
 * Guard for plugins/withAndroidEarlyLink.js, which edits the generated
 * MainActivity.kt twice: onNewIntent keeps a link or a push tap that arrives
 * before the app has loaded, and onCreate drops an old one when Android
 * recreates the activity.
 *
 * It runs the plugin on the MainActivity.kt of the installed Expo template. No
 * unit test can run the Kotlin.
 */

import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';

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
const BUNDLE_IMPORT = 'import android.os.Bundle\n';
const IMPORTS = [
  'import android.content.Intent\n',
  'import expo.modules.notifications.notifications.NotificationManager\n',
  'import expo.modules.notifications.service.NotificationsService\n',
];
const HAND_OVER =
  '      intent.extras?.let { NotificationManager.onNotificationResponseFromExtras(it) }\n';
const REMOVE_KEY =
  '      intent.removeExtra(NotificationsService.GOOGLE_MESSAGE_ID_KEY)\n';
const METHOD = `  // Keep a link or a push tap that arrives before the app has loaded. Android can
  // end the app in the background and bring this activity back for it. Expo and
  // React Native drop it then. Linking.getInitialURL() finds a stored link, and
  // expo-notifications keeps a push tap until the app listens.
  override fun onNewIntent(intent: Intent) {
    if (intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(intent)
    }
    if (intent.hasExtra(NotificationsService.GOOGLE_MESSAGE_ID_KEY)) {
${HAND_OVER}      // Without the key, expo-notifications does not deliver this tap again.
${REMOVE_KEY}    }
    super.onNewIntent(intent)
  }

`;
const CREATE_LINE = '  override fun onCreate(savedInstanceState: Bundle?) {\n';
const DROP_OLD_EXTRAS = `    if (reopened && intent.hasExtra(NotificationsService.GOOGLE_MESSAGE_ID_KEY)) {
      setIntent(Intent(intent).replaceExtras(Bundle()))
    }
`;
const DROP_OLD = `    // Do not open an old link or push tap again. Android gives a recreated activity
    // the intent that first started it. A new one comes through onNewIntent.
    val reopened = savedInstanceState != null ||
      (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (reopened && intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(Intent(intent).setAction(Intent.ACTION_MAIN).setData(null))
    }
${DROP_OLD_EXTRAS}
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

/** `parts` are all in `text`, in this order. */
const expectInOrder = (text: string, parts: string[]) => {
  const places = parts.map((part) => text.indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
};

/** Each edit is there once; the second is the first code in onCreate. */
const expectBothEdits = (patched: string) => {
  for (const line of IMPORTS) {
    expect(countOf(patched, line)).toBe(1);
  }
  expect(countOf(patched, CLASS_LINE + METHOD)).toBe(1);
  expect(countOf(patched, CREATE_LINE + DROP_OLD)).toBe(1);
};

describe('withAndroidEarlyLink', () => {
  it('starts from a template that does not handle onNewIntent', () => {
    // If Expo's template gains one, the plugin may no longer be needed.
    expect(template).not.toContain('onNewIntent');
    expect(countOf(template, CLASS_LINE)).toBe(1);
    expect(countOf(template, CREATE_LINE)).toBe(1);
    expect(countOf(template, BUNDLE_IMPORT)).toBe(1);
  });

  it('adds the imports and both edits, and changes nothing else', async () => {
    const patched = await run(template);
    expectBothEdits(patched);
    const added = [...IMPORTS, METHOD, DROP_OLD];
    expect(added.reduce((text, part) => text.replace(part, ''), patched)).toBe(
      template
    );
  });

  it('hands a push tap over once, before super.onNewIntent', async () => {
    const patched = await run(template);
    expect(countOf(patched, HAND_OVER)).toBe(1);
    expect(countOf(patched, REMOVE_KEY)).toBe(1);
    expectInOrder(patched, [
      HAND_OVER,
      REMOVE_KEY,
      '    super.onNewIntent(intent)\n',
    ]);
  });

  it('drops the old push extras before super.onCreate', async () => {
    const patched = await run(template);
    expect(countOf(patched, DROP_OLD_EXTRAS)).toBe(1);
    expectInOrder(patched, [
      'val reopened =',
      DROP_OLD_EXTRAS,
      'super.onCreate(null)',
    ]);
  });

  it.each(IMPORTS)('does not add a second %s', async (line) => {
    const source = template.replace(/^import /m, `${line}import `);
    const patched = await run(source);
    expectBothEdits(patched);
    const added = [
      ...IMPORTS.filter((other) => other !== line),
      METHOD,
      DROP_OLD,
    ];
    expect(added.reduce((text, part) => text.replace(part, ''), patched)).toBe(
      source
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
      // An old link or tap goes before the splash screen and React Native start.
      expectInOrder(patched, [
        DROP_OLD,
        'SplashScreenManager.registerOnActivity(this)',
        'super.onCreate(null)',
      ]);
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

  it('throws when Bundle is not imported', async () => {
    const source = template.replace(BUNDLE_IMPORT, '');
    await expect(run(source)).rejects.toThrow(/android\.os\.Bundle/);
    const patched = await run(template);
    await expect(run(patched.replace(BUNDLE_IMPORT, ''))).rejects.toThrow(
      /android\.os\.Bundle/
    );
  });

  it.each([
    ['setIntent', '      setIntent(intent)\n'],
    ['Intent import', IMPORTS[0]],
    ['NotificationManager import', IMPORTS[1]],
    ['NotificationsService import', IMPORTS[2]],
    ['push tap hand-over', HAND_OVER],
    ['removeExtra', REMOVE_KEY],
    ['old push extras check', DROP_OLD_EXTRAS],
    ['onNewIntent edit', METHOD],
    ['onCreate edit', DROP_OLD],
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

  it('throws on the older patch, which only knew links', async () => {
    const older = `  // Keep a link that arrives before the app has loaded.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
  }

`;
    await expect(
      run(template.replace(CLASS_LINE, CLASS_LINE + older))
    ).rejects.toThrow(/older patch.*prebuild --clean/);
  });

  it('throws when MainActivity is not Kotlin', async () => {
    await expect(run(template, plugin(app()), 'java')).rejects.toThrow(
      /Kotlin/
    );
  });

  it('is registered in app.config.js', () => {
    expect(appConfig.expo.plugins).toContain(plugin);
  });

  it('fits the installed expo-notifications', () => {
    const root = join(
      dirname(require.resolve('expo-notifications/package.json')),
      'android/src/main/java/expo/modules/notifications'
    );
    const read = (file: string) => readFileSync(join(root, file), 'utf8');
    const listener = read(
      'service/delegates/ExpoNotificationLifecycleListener.kt'
    );
    const onNewIntent = listener.slice(
      listener.indexOf('override fun onNewIntent('),
      listener.indexOf('private fun isFCMIntent(')
    );
    const skip = onNewIntent.search(
      /if \(!isFCMIntent\(extras\)\) \{\s*return false\s*\}/
    );
    const deliver = onNewIntent.indexOf(
      'NotificationManager.onNotificationResponseFromExtras(extras)'
    );
    const checks: [string, boolean][] = [
      [
        'NotificationManager has no onNotificationResponseFromExtras(extras: Bundle). MainActivity hands a push tap to it.',
        /^ {2}fun onNotificationResponseFromExtras\(extras: Bundle\)/m.test(
          read('notifications/NotificationManager.kt')
        ),
      ],
      [
        'NotificationsService has no public GOOGLE_MESSAGE_ID_KEY. MainActivity finds a push tap by it.',
        /^ +const val GOOGLE_MESSAGE_ID_KEY = "google\.message_id"$/m.test(
          read('service/NotificationsService.kt')
        ),
      ],
      [
        'ExpoNotificationLifecycleListener.onNewIntent no longer skips an intent without GOOGLE_MESSAGE_ID_KEY. A push tap could be delivered twice.',
        skip !== -1 &&
          skip < deliver &&
          /private fun isFCMIntent\(extras: Bundle\): Boolean \{\s*return extras\.containsKey\(GOOGLE_MESSAGE_ID_KEY\)\s*\}/.test(
            listener
          ),
      ],
    ];
    // The messages of the failed checks: what changed in the library.
    expect(checks.filter(([, ok]) => !ok).map(([message]) => message)).toEqual(
      []
    );
  });
});
