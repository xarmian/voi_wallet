/**
 * Guard for modules/voi-modal-close, which adjusts React Native's modal window
 * on iOS so that one told to close before it was shown is closed after all.
 *
 * The module finds two classes and three methods by name, and does nothing if
 * one is missing. This checks the names against the installed React Native. No
 * unit test can run the Objective-C.
 */

import { readFileSync } from 'fs';
import { dirname, join } from 'path';

const MODAL_DIR = join(
  dirname(require.resolve('react-native/package.json')),
  'React/Fabric/Mounting/ComponentViews/Modal'
);
const nativeModule = readFileSync(
  join(__dirname, '../../../modules/voi-modal-close/ios/VoiModalClose.m'),
  'utf8'
);

/** The body of a class in the installed React Native. */
function implementationOf(className: string) {
  const source = readFileSync(join(MODAL_DIR, `${className}.mm`), 'utf8');
  return new RegExp(`^@implementation ${className}\\b[^]*?^@end`, 'm').exec(
    source
  )?.[0];
}

const HOST = 'RCTModalHostViewComponentView';
const WINDOW = 'RCTFabricModalHostViewController';

describe('voi-modal-close', () => {
  it.each([HOST, WINDOW])('finds the class %s', (className) => {
    expect(nativeModule).toContain(`NSClassFromString(@"${className}")`);
    expect(implementationOf(className)).toBeDefined();
  });

  it.each(['presentViewController', 'dismissViewController'])(
    'finds the method %s:animated:completion:',
    (name) => {
      expect(nativeModule).toContain(
        `NSSelectorFromString(@"${name}:animated:completion:")`
      );
      expect(implementationOf(HOST)).toMatch(
        new RegExp(
          `^- \\(void\\)${name}:\\(UIViewController \\*\\)\\w+\\s+` +
            `animated:\\(BOOL\\)\\w+\\s+` +
            `completion:\\(void \\(\\^\\)\\(void\\)\\)\\w+\\s*\\{`,
          'm'
        )
      );
    }
  );

  // viewDidAppear: is UIKit's own. The module overrides it on this class.
  it('overrides viewDidAppear: on a view controller', () => {
    expect(nativeModule).toContain('NSSelectorFromString(@"viewDidAppear:")');
    expect(readFileSync(join(MODAL_DIR, `${WINDOW}.h`), 'utf8')).toMatch(
      new RegExp(`@interface ${WINDOW} : UIViewController\\b`)
    );
  });
});
