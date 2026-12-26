const { withMainActivity } = require('expo/config-plugins');

// Keep a link that reaches Android's MainActivity before the app has loaded,
// and do not open an old one again.
//
// 1. Android can end the app's process in the background and keep its card in
// the recent apps. A link then starts a new process and brings the old activity
// back: the activity's own intent is still its old start, without the link, and
// the link comes separately, through onNewIntent. Neither Expo nor React Native
// passes it on before the app has loaded, and Linking.getInitialURL() later
// reads the old intent, so the link is lost.
//
// The fix: store a link in the activity, where getInitialURL() finds it. Other
// intents (the launcher, a notification) leave the stored one alone.
//
// 2. Android keeps the intent that first started the activity and gives it to
// every new instance, whatever setIntent stored. A link that started the app
// would open again each time Android recreates the activity.
//
// The fix: take the link out of the intent at the start of onCreate when the
// activity is recreated or opened from the recent apps. The extras stay:
// expo-notifications reads them in super.onCreate.
//
// This edits a generated file, so it must fail loudly rather than do nothing:
// it throws unless each anchor is found exactly once, if MainActivity already
// has an onNewIntent, and on a file that has only part of the edits. It is
// idempotent (the markers) so repeated prebuilds don't stack edits.

const NEW_INTENT_MARKER = 'Keep a link that arrives before the app has loaded.';
const CREATE_MARKER = 'Do not open an old link again.';

const CLASS_ANCHOR = 'class MainActivity : ReactActivity() {\n';
const CLASS_REPLACEMENT = `${CLASS_ANCHOR}  // ${NEW_INTENT_MARKER} Android can end the app
  // in the background and bring this activity back for a link. React Native
  // drops the link then, and Linking.getInitialURL() would not find it.
  override fun onNewIntent(intent: Intent) {
    if (intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(intent)
    }
    super.onNewIntent(intent)
  }

`;

const CREATE_ANCHOR =
  '  override fun onCreate(savedInstanceState: Bundle?) {\n';
const CREATE_REPLACEMENT = `${CREATE_ANCHOR}    // ${CREATE_MARKER} Android gives a recreated activity the
    // intent that first started it. A new link comes through onNewIntent.
    val reopened = savedInstanceState != null ||
      (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (reopened && intent.action == Intent.ACTION_VIEW && intent.data != null) {
      setIntent(Intent(intent).setAction(Intent.ACTION_MAIN).setData(null))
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

const IMPORT = 'import android.content.Intent\n';
const HAS_IMPORT = /^import android\.content\.Intent$/m;
const FIRST_IMPORT = /^import /m;
const ON_NEW_INTENT = /\bfun\s+onNewIntent\b/g;

function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

function patchSource(source) {
  const methods = (source.match(ON_NEW_INTENT) ?? []).length;
  if (methods > (source.includes(NEW_INTENT_MARKER) ? 1 : 0)) {
    throw new Error(
      'withAndroidEarlyLink: MainActivity.kt already has an onNewIntent. Merge the two by hand: a link must reach setIntent before super.onNewIntent.'
    );
  }
  if (EDITS.some(({ marker }) => source.includes(marker))) {
    // A marker is only one line of one edit, so it does not prove the rest.
    const complete =
      HAS_IMPORT.test(source) &&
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
  if (!FIRST_IMPORT.test(source)) {
    throw new Error(
      'withAndroidEarlyLink: found no import in MainActivity.kt. The template changed; re-read it.'
    );
  }
  const withImport = HAS_IMPORT.test(source)
    ? source
    : source.replace(FIRST_IMPORT, (first) => `${IMPORT}${first}`);
  return EDITS.reduce(
    (text, { anchor, replacement }) => text.replace(anchor, () => replacement),
    withImport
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
