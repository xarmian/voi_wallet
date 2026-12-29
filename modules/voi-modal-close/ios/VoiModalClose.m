#import <UIKit/UIKit.h>
#import <objc/runtime.h>

// Close a React Native window that was told to close before iOS showed it.
//
// iOS queues a window that is asked for while another one is closing. If that
// window is told to close before it has shown, iOS ignores the close and shows
// it anyway: empty, on top, taking every touch. React Native counts it as closed
// by then, so nothing is left to close it. NativeModal.tsx prevents this while
// it is mounted; this also covers a window whose screen is gone.
//
// So a window told to close while it is not on screen, or still closing from the
// time before, is marked, and is closed as soon as it has appeared. Every opening
// clears the mark: a window that went away with the one below it is marked too,
// and must stay open the next time.

typedef void (*WindowMethod)(id, SEL, UIViewController *, BOOL, id);
typedef void (*AppearMethod)(id, SEL, BOOL);

static char closeOnAppearKey;

static BOOL closesOnAppear(UIViewController *window) {
  return objc_getAssociatedObject(window, &closeOnAppearKey) != nil;
}

static void setClosesOnAppear(UIViewController *window, BOOL closes) {
  objc_setAssociatedObject(window, &closeOnAppearKey, closes ? @YES : nil, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
}

@interface VoiModalClose : NSObject
@end

@implementation VoiModalClose

+ (void)load {
  // Looked up by name: a React Native update can rename them.
  // modalClose.test.ts checks the names against the installed version.
  Class hostClass = NSClassFromString(@"RCTModalHostViewComponentView");
  Class windowClass = NSClassFromString(@"RCTFabricModalHostViewController");
  SEL presentName = NSSelectorFromString(@"presentViewController:animated:completion:");
  SEL dismissName = NSSelectorFromString(@"dismissViewController:animated:completion:");
  SEL appearName = NSSelectorFromString(@"viewDidAppear:");
  Method present = class_getInstanceMethod(hostClass, presentName);
  Method dismiss = class_getInstanceMethod(hostClass, dismissName);
  Method appear = class_getInstanceMethod(windowClass, appearName);
  if (!present || !dismiss || !appear) {
    NSLog(@"VoiModalClose: React Native's modal classes have changed, nothing is adjusted");
    return;
  }

  WindowMethod originalPresent = (WindowMethod)method_getImplementation(present);
  WindowMethod originalDismiss = (WindowMethod)method_getImplementation(dismiss);
  AppearMethod originalAppear = (AppearMethod)method_getImplementation(appear);

  // class_replaceMethod changes only the class it is given. viewDidAppear: comes
  // from UIViewController: this adds an override, and leaves UIViewController alone.
  class_replaceMethod(
      hostClass,
      presentName,
      imp_implementationWithBlock(^(id host, UIViewController *window, BOOL animated, id completion) {
        setClosesOnAppear(window, NO);
        originalPresent(host, presentName, window, animated, completion);
      }),
      method_getTypeEncoding(present));

  class_replaceMethod(
      hostClass,
      dismissName,
      imp_implementationWithBlock(^(id host, UIViewController *window, BOOL animated, id completion) {
        if (!window.presentingViewController || window.isBeingDismissed) {
          setClosesOnAppear(window, YES);
        }
        originalDismiss(host, dismissName, window, animated, completion);
      }),
      method_getTypeEncoding(dismiss));

  class_replaceMethod(
      windowClass,
      appearName,
      imp_implementationWithBlock(^(UIViewController *window, BOOL animated) {
        originalAppear(window, appearName, animated);
        if (closesOnAppear(window)) {
          setClosesOnAppear(window, NO);
          [window dismissViewControllerAnimated:NO completion:nil];
        }
      }),
      method_getTypeEncoding(appear));
}

@end
