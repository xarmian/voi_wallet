import ExpoModulesCore
import Foundation
import WebKit

public class VoiWipeCachesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("VoiWipeCaches")

    // Every WebView's cookies, storage and caches (the shared default store).
    // Resolves true only when the store reads back empty.
    AsyncFunction("clearWebData") { (promise: Promise) in
      let store = WKWebsiteDataStore.default()
      let types = WKWebsiteDataStore.allWebsiteDataTypes()
      store.removeData(ofTypes: types, modifiedSince: Date.distantPast) {
        store.fetchDataRecords(ofTypes: types) { records in
          promise.resolve(records.isEmpty)
        }
      }
    }.runOnQueue(.main)

    // The shared URL cache and every HTTP cookie.
    AsyncFunction("clearHttpCache") { () -> Bool in
      URLCache.shared.removeAllCachedResponses()
      let cookies = HTTPCookieStorage.shared
      for cookie in cookies.cookies ?? [] {
        cookies.deleteCookie(cookie)
      }
      // URLCache offers no way to confirm it is empty, so returning without a
      // throw counts as done.
      return true
    }.runOnQueue(.main)
  }
}
