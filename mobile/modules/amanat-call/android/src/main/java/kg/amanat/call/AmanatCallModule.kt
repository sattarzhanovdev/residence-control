package kg.amanat.call

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject

class AmanatCallModule : Module() {
  companion object {
    private var instance: AmanatCallModule? = null
    private var pendingAnswer: Map<String, Any?>? = null
    fun emitStatic(name: String, body: Map<String, Any?>) {
      try { instance?.sendEvent(name, body) } catch (_: Exception) {}
    }
  }

  private val ctx get() = requireNotNull(appContext.reactContext)

  // приложение открыли с уведомления-звонка: «answer» — сразу разговор, «ring» — экран входящего звонка
  private fun handleIntent(activity: Activity?, intent: Intent?) {
    val raw = intent?.getStringExtra(CallNotifier.EXTRA_CALL) ?: return
    val action = intent.getStringExtra(CallNotifier.EXTRA_ACTION) ?: "ring"
    intent.removeExtra(CallNotifier.EXTRA_CALL)
    val o = JSONObject(raw)
    val call = o.keys().asSequence().associateWith { o.optString(it) } + mapOf("action" to action)
    // поверх экрана блокировки и с включением экрана — как обычный звонок
    if (activity != null && Build.VERSION.SDK_INT >= 27) { activity.setShowWhenLocked(true); activity.setTurnScreenOn(true) }
    pendingAnswer = call
    emitStatic("onAnswer", call)
  }

  override fun definition() = ModuleDefinition {
    Name("AmanatCall")
    Events("onAnswer", "onEnd", "onToken")

    OnCreate {
      instance = this@AmanatCallModule
      val a = appContext.currentActivity
      handleIntent(a, a?.intent)
    }
    OnDestroy { if (instance === this@AmanatCallModule) instance = null }
    OnNewIntent { intent -> handleIntent(appContext.currentActivity, intent) }

    AsyncFunction("getPushTokenAsync") { promise: Promise ->
      try {
        FirebaseMessaging.getInstance().token
          .addOnSuccessListener { promise.resolve(mapOf("token" to it, "platform" to "android")) }
          .addOnFailureListener { promise.resolve(null) }
      } catch (_: Exception) { promise.resolve(null) } // Firebase не настроен (нет google-services.json)
    }
    Function("getPushToken") { null }
    Function("setAuth") { api: String, token: String -> CallNotifier.saveAuth(ctx, api, token) }
    Function("clearAuth") { CallNotifier.clearAuth(ctx) }
    Function("showIncoming") { call: Map<String, Any?> ->
      CallNotifier.show(ctx, call.mapValues { (_, v) -> if (v is Boolean) (if (v) "1" else "0") else v?.toString() ?: "" })
    }
    Function("endCall") { callId: String -> CallNotifier.cancel(ctx, callId) }
    Function("takeAnsweredCall") { val c = pendingAnswer; pendingAnswer = null; c }
    AsyncFunction("requestPermissions") { promise: Promise ->
      if (Build.VERSION.SDK_INT >= 33 &&
        ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        appContext.currentActivity?.let { ActivityCompat.requestPermissions(it, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7301) }
      }
      promise.resolve(true)
    }
  }
}
