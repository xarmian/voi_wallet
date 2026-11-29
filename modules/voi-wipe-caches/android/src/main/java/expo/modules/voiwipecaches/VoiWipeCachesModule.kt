package expo.modules.voiwipecaches

import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class VoiWipeCachesModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("VoiWipeCaches")

    // Every WebView's cookies, storage and cache. These are process-wide and
    // safe with a live WebView. The app_webview directory is never deleted: a
    // live WebView process holds it. Resolves true once the cookie removal has
    // reported and no step threw.
    AsyncFunction("clearWebData") { promise: Promise ->
      val ctx = context
      val failures = mutableListOf<Throwable>()
      fun attempt(step: () -> Unit) {
        try {
          step()
        } catch (e: Throwable) {
          failures.add(e)
        }
      }
      fun settle() = promise.resolve(failures.isEmpty())

      val cookies = try {
        CookieManager.getInstance()
      } catch (e: Throwable) {
        failures.add(e)
        null
      }
      attempt { WebStorage.getInstance().deleteAllData() }
      attempt {
        val webView = WebView(ctx)
        try {
          webView.clearCache(true)
        } finally {
          webView.destroy()
        }
      }
      if (cookies == null) {
        settle()
      } else {
        try {
          // The callback runs on this (main) looper, after this block returns.
          cookies.removeAllCookies { _ ->
            attempt { cookies.flush() }
            settle()
          }
        } catch (e: Throwable) {
          failures.add(e)
          settle()
        }
      }
    }.runOnQueue(Queues.MAIN)

    // React Native's OkHttp response cache (NetworkingModule, see
    // OkHttpClientProvider). No second client or Cache is opened on this
    // directory: two Caches on one directory corrupt each other. Resolves true
    // only if the directory is gone afterwards.
    AsyncFunction("clearHttpCache") { promise: Promise ->
      val dir = File(context.cacheDir, "http-cache")
      // The live client treats missing entries as misses and swallows write
      // errors, so caching stops until the next launch.
      val gone = try {
        dir.deleteRecursively()
        !dir.exists()
      } catch (e: Throwable) {
        false
      }
      promise.resolve(gone)
    }.runOnQueue(Queues.MAIN)
  }
}
