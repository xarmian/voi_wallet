package expo.modules.voiprocesssession

import android.content.Intent
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private val voiProcessSessionId: String = java.util.UUID.randomUUID().toString()

class VoiProcessSessionModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("VoiProcessSession")
    Constants("id" to voiProcessSessionId)
    Function("getId") { voiProcessSessionId }
    Function("forgetLink") { url: String -> forgetLink(url) }
  }

  // Takes a handled link out of the activity, so that getInitialURL does not
  // return it again after a JavaScript restart. Another link stays.
  private fun forgetLink(url: String) {
    val activity = runCatching { appContext.currentActivity }.getOrNull() ?: return
    // A new link is stored on the UI thread too, so none can arrive between the
    // check and the change.
    activity.runOnUiThread {
      runCatching {
        val intent = activity.intent
        if (intent?.action == Intent.ACTION_VIEW && intent.data?.toString() == url) {
          activity.intent = Intent(intent).setAction(Intent.ACTION_MAIN).setData(null)
        }
      }
    }
  }
}
