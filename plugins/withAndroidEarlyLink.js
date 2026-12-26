const { withMainActivity } = require('expo/config-plugins');

// Keep a link or a push tap that reaches Android's MainActivity before the app
// has loaded, and do not open an old one again.
//
// 1. Android can end the app's process or its activity in the background and
// keep its card in the recent apps. A link or a tap on a push notification then
// brings the old activity back: the activity's own intent is still its old
// start, and the new intent comes separately, through onNewIntent. Neither Expo
// nor React Native passes it on before the app has loaded, so it is lost.
//
// The fix for a link: store it in the activity, where Linking.getInitialURL()
// finds it. Other intents (the launcher, a notification) leave the stored one
// alone.
//
// The fix for a push tap: Firebase puts the message in the extras, always with
// GOOGLE_MESSAGE_ID_KEY. Give them to expo-notifications, which delivers the tap
// or keeps it until the app listens. Then remove the key: when Expo does pass
// the intent on, expo-notifications skips it and the tap is delivered only once.
//
// 2. Android keeps the intent that first started the activity and gives it to
// every new instance, whatever setIntent stored. A link or a push tap that
// started the app would open again each time Android recreates the activity. The
// old tap would also take the place of a new one: while expo-notifications waits
// for the app, it keeps only the first.
//
// The fix: when the activity is recreated or opened from the recent apps, take
// the link and the extras of a push out of the intent at the start of onCreate,
// because expo-notifications reads the extras in super.onCreate. A normal first
// start keeps both: that is how a link or a tap that starts the app gets through.
//
// This edits a generated file, so it must fail loudly rather than do nothing:
// it throws unless each anchor is found exactly once, if MainActivity already
// has an onNewIntent or does not import Bundle, and on a file that has only part
// of the edits. It is idempotent (the markers) so repeated prebuilds don't stack
// edits.

// Part of the comments below. An older version of the edits has them too, so its
// file is recognized and refused.
const NEW_INTENT_MARKER = 'that arrives before the app has loaded.';
const CREATE_MARKER = 'Do not open an old link';

const CLASS_ANCHOR = 'class MainActivity : ReactActivity() {\n';
const CLASS_REPLACEMENT = `${CLASS_ANCHOR}  // Keep a link or a push tap ${NEW_INTENT_MARKER} Android can
  // end the app in the background and bring this activity back for it. Expo and
  // React Native drop it then. Linking.getInitialURL() finds a stored link, and
  // expo-notifications keeps a push tap until the app listens.
  override fun onNewIntent(intent: Intent) {
    if (intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(intent)
    }
    if (intent.hasExtra(NotificationsService.GOOGLE_MESSAGE_ID_KEY)) {
      intent.extras?.let { NotificationManager.onNotificationResponseFromExtras(it) }
      // Without the key, expo-notifications does not deliver this tap again.
      intent.removeExtra(NotificationsService.GOOGLE_MESSAGE_ID_KEY)
    }
    super.onNewIntent(intent)
  }

`;

const CREATE_ANCHOR =
  '  override fun onCreate(savedInstanceState: Bundle?) {\n';
const CREATE_REPLACEMENT = `${CREATE_ANCHOR}    // ${CREATE_MARKER} or push tap again. Android gives a recreated activity
    // the intent that first started it. A new one comes through onNewIntent.
    val reopened = savedInstanceState != null ||
      (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (reopened && intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(Intent(intent).setAction(Intent.ACTION_MAIN).setData(null))
    }
    if (reopened && intent.hasExtra(NotificationsService.GOOGLE_MESSAGE_ID_KEY)) {
      setIntent(Intent(intent).replaceExtras(Bundle()))
    }

`;

const EDITS = [
  {
    line: 'class',
    marker: NEW_INTENT_MARKER,
    anchor: CLASS_ANCHOR,
    replacement: CLASS_REPLACEMENT,
  },
  {
    line: 'onCreate',
    marker: CREATE_MARKER,
    anchor: CREATE_ANCHOR,
    replacement: CREATE_REPLACEMENT,
  },
];

const IMPORTS = [
  'import android.content.Intent\n',
  'import expo.modules.notifications.notifications.NotificationManager\n',
  'import expo.modules.notifications.service.NotificationsService\n',
];
// The template already has this one.
const BUNDLE_IMPORT = 'import android.os.Bundle\n';
const FIRST_IMPORT = /^import /m;
const ON_NEW_INTENT = /\bfun\s+onNewIntent\b/g;

function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/** Whether `line` is a whole line of `source`. */
function hasLine(source, line) {
  return `\n${source}`.includes(`\n${line}`);
}

function patchSource(source) {
  const methods = (source.match(ON_NEW_INTENT) ?? []).length;
  if (methods > (source.includes(NEW_INTENT_MARKER) ? 1 : 0)) {
    throw new Error(
      'withAndroidEarlyLink: MainActivity.kt already has an onNewIntent. Merge the two by hand: a link must reach setIntent, and a push tap expo-notifications, before super.onNewIntent.'
    );
  }
  if (!FIRST_IMPORT.test(source)) {
    throw new Error(
      'withAndroidEarlyLink: found no import in MainActivity.kt. The template changed; re-read it.'
    );
  }
  if (!hasLine(source, BUNDLE_IMPORT)) {
    throw new Error(
      'withAndroidEarlyLink: MainActivity.kt does not import android.os.Bundle. The template changed; re-read it.'
    );
  }
  if (EDITS.some(({ marker }) => source.includes(marker))) {
    // A marker is only one line of one edit, so it does not prove the rest.
    const complete =
      IMPORTS.every((line) => hasLine(source, line)) &&
      EDITS.every(({ replacement }) => countOf(source, replacement) === 1);
    if (!complete) {
      throw new Error(
        'withAndroidEarlyLink: MainActivity.kt carries the marker but only part of the edit (partial or older patch). Run `npx expo prebuild --clean -p android`.'
      );
    }
    return source;
  }
  for (const { line, anchor } of EDITS) {
    const n = countOf(source, anchor);
    if (n !== 1) {
      throw new Error(
        `withAndroidEarlyLink: expected the ${line} line once in MainActivity.kt, found ${n}. The template changed; re-read it.`
      );
    }
  }
  const missing = IMPORTS.filter((line) => !hasLine(source, line)).join('');
  const withImports = source.replace(
    FIRST_IMPORT,
    (first) => `${missing}${first}`
  );
  return EDITS.reduce(
    (text, { anchor, replacement }) => text.replace(anchor, () => replacement),
    withImports
  );
}

const withAndroidEarlyLink = (config) =>
  withMainActivity(config, (config) => {
    const { language, contents } = config.modResults;
    if (language !== 'kt') {
      throw new Error(
        `withAndroidEarlyLink: MainActivity must be Kotlin, found ${language}.`
      );
    }
    config.modResults.contents = patchSource(contents);
    return config;
  });

module.exports = withAndroidEarlyLink;
