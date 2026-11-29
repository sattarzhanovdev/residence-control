package kg.amanat.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

// «Отклонить» на уведомлении-звонке: убираем звонок и сообщаем серверу
class CallActionReceiver : BroadcastReceiver() {
  override fun onReceive(ctx: Context, intent: Intent) {
    val callId = intent.getStringExtra("callId") ?: return
    if (intent.action == CallNotifier.ACTION_DECLINE) {
      CallNotifier.cancel(ctx, callId)
      CallNotifier.post(ctx, "calls/$callId/hangup")
      AmanatCallModule.emitStatic("onEnd", mapOf("callId" to callId))
    }
  }
}
