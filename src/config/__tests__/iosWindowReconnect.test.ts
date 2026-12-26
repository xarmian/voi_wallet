/**
 * Guard for plugins/withIosWindowReconnect.js, which edits the generated
 * SceneDelegate.swift: when iOS connects a new scene to the running app, the
 * app keeps its window instead of starting React Native a second time.
 *
 * It runs the plugin on the SceneDelegate.swift of the installed Expo template,
 * in a temporary folder. No unit test can run the Swift.
 */

import { execFileSync } from 'child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

type Plugin = {
  (config: unknown): {
    mods: { ios: { dangerous: (config: unknown) => Promise<unknown> } };
  };
  patchSource: (source: string) => string;
};
// require() keeps tsc from needing declaration files for the root-level CJS
// config plugin and app.config.js.
const plugin = require('../../../plugins/withIosWindowReconnect.js') as Plugin;
const { patchSource } = plugin;
const appConfig = require('../../../app.config.js').default as {
  expo: { plugins: unknown[] };
};

const templateFile = (name: string) =>
  execFileSync(
    'tar',
    [
      '-xzOf',
      require.resolve('expo/template.tgz'),
      `package/ios/HelloWorld/${name}`,
    ],
    { encoding: 'utf8' }
  );
const template = templateFile('SceneDelegate.swift');

const CLASS_LINE = 'class SceneDelegate: ExpoAppSceneDelegate {\n';
const IMPORT = 'import UIKit\n';
const SUPER_CALL =
  '      super.scene(scene, willConnectTo: session, options: connectionOptions)\n';
const METHOD = `  // Keep the running app when iOS connects a new scene to it. iOS can drop the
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
${SUPER_CALL}      return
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
const OTHER_METHOD = `  override func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
  }

`;

const countOf = (text: string, part: string) => text.split(part).length - 1;

describe('withIosWindowReconnect', () => {
  const tempDirs: string[] = [];
  afterAll(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** An ios folder; `source` is its SceneDelegate.swift, if it has one. */
  function iosFolder(source?: string) {
    const root = mkdtempSync(join(tmpdir(), 'ios-window-'));
    tempDirs.push(root);
    const file = join(root, 'App/SceneDelegate.swift');
    mkdirSync(dirname(file));
    if (source !== undefined) {
      writeFileSync(file, source);
    }
    return { root, file };
  }

  /** Runs the plugin's mod the way a prebuild does. */
  async function run(platformProjectRoot: string, projectName = 'App') {
    const app = { name: 'app', slug: 'app' };
    await plugin(app).mods.ios.dangerous({
      ...app,
      modRequest: { platformProjectRoot, projectName },
      modResults: null,
    });
  }

  it('starts from a template that leaves the connection to Expo', () => {
    expect(template).not.toContain('willConnectTo');
    expect(countOf(template, CLASS_LINE)).toBe(1);
    // The new method reads the window that Expo stores there at the first start.
    expect(templateFile('AppDelegate.swift')).toContain(
      '  var window: UIWindow?\n'
    );
  });

  it('adds the import and the method, and changes nothing else', () => {
    expect(patchSource(template)).toBe(
      `${IMPORT}${template.replace(CLASS_LINE, CLASS_LINE + METHOD)}`
    );
  });

  it('does not add a second UIKit import', () => {
    const source = template.replace(/^/, IMPORT);
    expect(patchSource(source)).toBe(patchSource(template));
  });

  it('writes the file of the project, and changes nothing the second time', async () => {
    const { root, file } = iosFolder(template);
    await run(root);
    expect(readFileSync(file, 'utf8')).toBe(patchSource(template));
    await run(root);
    expect(readFileSync(file, 'utf8')).toBe(patchSource(template));
  });

  it('throws when the project has no SceneDelegate.swift', async () => {
    await expect(run(iosFolder().root)).rejects.toThrow(
      /found no .*SceneDelegate\.swift/
    );
    await expect(run(iosFolder(template).root, 'Other')).rejects.toThrow(
      /found no .*SceneDelegate\.swift/
    );
  });

  it.each([
    ['no', template.replace(CLASS_LINE, 'class SceneDelegate: Other {\n')],
    ['a second', `${template}\n${CLASS_LINE}}\n`],
  ])('throws when there is %s matching class line', (_name, source) => {
    expect(() => patchSource(source)).toThrow(/class line once.*found [02]/);
  });

  it('throws when there is no import to put its own next to', () => {
    expect(() =>
      patchSource(template.replace(/^internal import .*\n/gm, ''))
    ).toThrow(/no import/);
  });

  it('throws when SceneDelegate already handles the connection', () => {
    for (const source of [template, patchSource(template)]) {
      expect(() =>
        patchSource(source.replace(CLASS_LINE, CLASS_LINE + OTHER_METHOD))
      ).toThrow(/already has a scene\(_:willConnectTo:options:\)/);
    }
  });

  it.each([
    ['import', IMPORT],
    ['first start', SUPER_CALL],
    ['window move', '    runningWindow.windowScene = windowScene\n'],
    [
      'link',
      '      self.scene(scene, openURLContexts: connectionOptions.urlContexts)\n',
    ],
  ])('throws when only part of its edit is there: no %s', (_name, part) => {
    const patched = patchSource(template);
    expect(countOf(patched, part)).toBe(1);
    expect(() => patchSource(patched.replace(part, ''))).toThrow(
      /only part of the edit.*prebuild --clean -p ios/
    );
  });

  it('is registered in app.config.js', () => {
    expect(appConfig.expo.plugins).toContain(plugin);
  });

  it('fits the installed ExpoAppSceneDelegate', () => {
    const source = readFileSync(
      join(
        dirname(require.resolve('expo/package.json')),
        'ios/Expo/ExpoAppSceneDelegate.swift'
      ),
      'utf8'
    ).replace(/\s+/g, ' ');
    const expected = [
      'open var window: UIWindow?',
      // Where the new method finds the running window.
      'provider.window = window',
      'open func scene( _ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions )',
      'open func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>)',
      'open func scene(_ scene: UIScene, continue userActivity: NSUserActivity)',
      'open func windowScene( _ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem, completionHandler: @escaping (Bool) -> Void )',
    ];
    // What is no longer there.
    expect(expected.filter((part) => !source.includes(part))).toEqual([]);
  });
});
