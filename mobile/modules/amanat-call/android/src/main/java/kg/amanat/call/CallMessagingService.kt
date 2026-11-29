package kg.amanat.call

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

// Push с сервера: «call» — показать звонок, «call-end» — перестать звонить
class CallMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(msg: RemoteMessage) {
    val d = msg.data
    val callId = d["callId"] ?: return
    when (d["type"]) {
      "call" -> CallNotifier.show(applicationContext, d)
      "call-end" -> {
        CallNotifier.cancel(applicationContext, callId)
        AmanatCallModule.emitStatic("onEnd", mapOf("callId" to callId))
      }
    }
  }

  override fun onNewToken(token: String) {
    AmanatCallModule.emitStatic("onToken", mapOf("token" to token, "platform" to "android"))
  }
}
