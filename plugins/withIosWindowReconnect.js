const fs = require('fs');
const path = require('path');

const { withDangerousMod } = require('expo/config-plugins');

// Keep the running app when iOS connects a new scene (the window's place on the
// screen) to it.
//
// iOS can drop the scene of an app in the background and keep its process. When
// the person comes back, it connects a new scene. Expo's scene delegate then
// makes a new window and starts React Native again in the running host: a second
// copy of the app mounts under a new splash screen. A link that comes with the
// connection only goes into the launch options, which the running JavaScript
// does not read again.
//
// The fix: when the app already has a window, move it to the new scene, and hand
// over links, user activities and a quick action the way a running app gets
// them. At the first start AppDelegate has no window yet, so Expo's own code
// runs.
//
// This edits a generated file, so it must fail loudly rather than do nothing: it
// throws if SceneDelegate.swift is missing, unless its anchor is found exactly
// once, if the class already handles the connection, and on a file that has only
// part of the edit. It is idempotent (the marker) so repeated prebuilds don't
// stack edits.

// Part of the comment below. An older version of the edit has it too, so its
// file is recognized and refused.
const MARKER = 'Keep the running app when iOS connects a new scene to it.';

const CLASS_ANCHOR = 'class SceneDelegate: ExpoAppSceneDelegate {\n';
const CLASS_REPLACEMENT = `${CLASS_ANCHOR}  // ${MARKER} iOS can drop the
  // scene of an app in the background and keep its process. Expo would start
  // React Native a second time then, under a new splash screen. Move the window
  // to the new scene instead. The app has no window yet at its first start.
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
      let runningWindow = (UIApplication.shared.delegate as? AppDelegate)?.window else {
      super.scene(scene, willConnectTo: session, options: connectionOptions)
      return
    }
    runningWindow.windowScene = windowScene
    window = runningWindow
    runningWindow.makeKeyAndVisible()
    // Hand over what came with the connection the way a running app gets it.
    if !connectionOptions.urlContexts.isEmpty {
      self.scene(scene, openURLContexts: connectionOptions.urlContexts)
    }
    connectionOptions.userActivities.forEach { self.scene(scene, continue: $0) }
    if let shortcutItem = connectionOptions.shortcutItem {
      self.windowScene(windowScene, performActionFor: shortcutItem) { _ in }
    }
  }

`;

const UIKIT_IMPORT = 'import UIKit\n';
const FIRST_IMPORT = /^(internal )?import /m;
const CONNECT_METHOD = /\bfunc\s+scene\s*\([^)]*\bwillConnectTo\b/g;

function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/** Whether `line` is a whole line of `source`. */
function hasLine(source, line) {
  return `\n${source}`.includes(`\n${line}`);
}

function patchSource(source) {
  const patched = source.includes(MARKER);
  const methods = (source.match(CONNECT_METHOD) ?? []).length;
  if (methods > (patched ? 1 : 0)) {
    throw new Error(
      'withIosWindowReconnect: SceneDelegate.swift already has a scene(_:willConnectTo:options:). Merge the two by hand: a running app must keep its window.'
    );
  }
  if (patched) {
    // The marker is only one line of the edit, so it does not prove the rest.
    if (
      !hasLine(source, UIKIT_IMPORT) ||
      countOf(source, CLASS_REPLACEMENT) !== 1
    ) {
      throw new Error(
        'withIosWindowReconnect: SceneDelegate.swift carries the marker but only part of the edit (partial or older patch). Run `npx expo prebuild --clean -p ios`.'
      );
    }
    return source;
  }
  if (!FIRST_IMPORT.test(source)) {
    throw new Error(
      'withIosWindowReconnect: found no import in SceneDelegate.swift. The template changed; re-read it.'
    );
  }
  const n = countOf(source, CLASS_ANCHOR);
  if (n !== 1) {
    throw new Error(
      `withIosWindowReconnect: expected the class line once in SceneDelegate.swift, found ${n}. The template changed; re-read it.`
    );
  }
  const withImport = hasLine(source, UIKIT_IMPORT)
    ? source
    : source.replace(FIRST_IMPORT, (first) => `${UIKIT_IMPORT}${first}`);
  return withImport.replace(CLASS_ANCHOR, () => CLASS_REPLACEMENT);
}

// There is no mod for SceneDelegate.swift. Prebuild has already copied the
// template and renamed its folder when the dangerous mods run.
const withIosWindowReconnect = (config) =>
  withDangerousMod(config, [
    'ios',
    (config) => {
      const { platformProjectRoot, projectName } = config.modRequest;
      const file = path.join(
        platformProjectRoot,
        projectName,
        'SceneDelegate.swift'
      );
      if (!fs.existsSync(file)) {
        throw new Error(
          `withIosWindowReconnect: found no ${file}. The template changed; re-read it.`
        );
      }
      const before = fs.readFileSync(file, 'utf8');
      const after = patchSource(before);
      if (after !== before) {
        fs.writeFileSync(file, after);
      }
      return config;
    },
  ]);

module.exports = withIosWindowReconnect;
module.exports.patchSource = patchSource;
