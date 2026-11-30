package expo.modules.voiwipecaches

import android.content.Context
import android.os.Build
import android.util.AndroidRuntimeException
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView
import androidx.webkit.WebStorageCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/**
 * The result of clearWebData, decided last, once every step has run. A
 * provider without DELETE_BROWSING_DATA keeps IndexedDB, OPFS and service
 * workers, so its clear is never complete even when no step threw.
 */
internal fun webDataCleared(failures: Int, browsingDataSupported: Boolean): Boolean =
  failures == 0 && browsingDataSupported

class VoiWipeCachesModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("VoiWipeCaches")

    // Every WebView's cookies, storage and cache, on the main thread. These are
    // process-wide and safe with a live WebView. The app_webview directory is
    // never deleted: a live WebView process holds it.
    AsyncFunction("clearWebData") { promise: Promise ->
      clearWebData(context, promise)
    }.runOnQueue(Queues.MAIN)

    // React Native's OkHttp response cache (NetworkingModule, see
    // OkHttpClientProvider), on the module's background queue: a file delete
    // needs no UI thread. No second client or Cache is opened on this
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
    }
  }

  /**
   * Resolves true once the cookie removal and the browsing-data delete have
   * both reported, and no step threw. A provider without the browsing-data
   * delete resolves false after every fallback step has run (see below). Every
   * callback runs on the main looper, like this function, so the count of
   * outstanding steps needs no lock.
   */
  private fun clearWebData(ctx: Context, promise: Promise) {
    // No WebView provider now (the System WebView is missing, disabled or
    // broken): no provider can load, so nothing can be cleared through the
    // WebView APIs. That says nothing about a provider that ran earlier, so
    // its data may remain in app_webview (never deleted here). It is reported
    // as cache:web-data, which is cache-only and never blocks boot.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
      WebView.getCurrentWebViewPackage() == null
    ) {
      promise.resolve(false)
      return
    }
    val cookies = try {
      CookieManager.getInstance()
    } catch (e: AndroidRuntimeException) {
      // How WebViewFactory reports a provider it cannot find or load
      // (MissingWebViewPackageException is not public); also the only check
      // below API 26. As above: nothing can be cleared, and data an earlier
      // provider stored may remain, so this is reported as not cleared.
      promise.resolve(false)
      return
    } catch (e: Throwable) {
      promise.resolve(false)
      return
    }

    val failures = mutableListOf<Throwable>()
    // Set by the feature check below. False means only part of the site data
    // can be cleared: every step still runs, but the result is false
    // (webDataCleared).
    var browsingDataSupported = false
    fun attempt(step: () -> Unit) {
      try {
        step()
      } catch (e: Throwable) {
        failures.add(e)
      }
    }
    // One for this function, released at its end, so a callback that reports
    // early cannot settle before every step has started.
    var pending = 1
    fun stepDone() {
      pending -= 1
      if (pending == 0) {
        promise.resolve(webDataCleared(failures.size, browsingDataSupported))
      }
    }
    fun startStep(start: (done: () -> Unit) -> Unit) {
      pending += 1
      try {
        start(::stepDone)
      } catch (e: Throwable) {
        failures.add(e)
        stepDone()
      }
    }

    startStep { done ->
      cookies.removeAllCookies { _ ->
        attempt { cookies.flush() }
        done()
      }
    }

    val browsingData = try {
      WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)
    } catch (e: Throwable) {
      failures.add(e)
      false
    }
    browsingDataSupported = browsingData
    if (browsingData) {
      // All site data, including IndexedDB, OPFS and service workers. The
      // Runnable is posted to the main looper.
      startStep { done ->
        WebStorageCompat.deleteBrowsingData(WebStorage.getInstance()) { done() }
      }
    } else {
      // A provider without DELETE_BROWSING_DATA: this clears the Web Storage
      // and Web SQL data only. Such providers keep IndexedDB, OPFS (origin
      // private file system) and service worker registrations, which no
      // public API removes; the app_webview directory holding them stays.
      // The cookie, storage and cache steps all still run, but the result is
      // false: the leftovers are reported as cache:web-data (cache-only, with
      // the website-data wording), as when no provider exists at all.
      attempt { WebStorage.getInstance().deleteAllData() }
    }

    attempt {
      val webView = WebView(ctx)
      try {
        webView.clearCache(true)
      } finally {
        webView.destroy()
      }
    }

    stepDone()
  }
}
