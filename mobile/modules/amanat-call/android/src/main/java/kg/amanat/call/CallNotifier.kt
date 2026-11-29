package kg.amanat.call

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

// Входящий звонок с домофона на Android: полноэкранное уведомление-звонок с мелодией (как обычный звонок).
// «Ответить» открывает приложение сразу на разговоре, «Отклонить» сообщает серверу.
object CallNotifier {
  const val CHANNEL = "incoming_calls"
  const val EXTRA_CALL = "amanatCall"
  const val EXTRA_ACTION = "amanatCallAction"
  const val ACTION_DECLINE = "kg.amanat.call.DECLINE"
  private const val PREFS = "amanat_call"

  fun notificationId(callId: String) = callId.hashCode()

  private fun ensureChannel(ctx: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val nm = ctx.getSystemService(NotificationManager::class.java)
    if (nm.getNotificationChannel(CHANNEL) != null) return
    val ch = NotificationChannel(CHANNEL, "Звонки с домофона", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "Входящие звонки с домофона"
      setSound(
        RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
      )
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 800, 800)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannel(ch)
  }

  private fun launch(ctx: Context, call: Map<String, String>, action: String): Intent? =
    ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)?.apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra(EXTRA_CALL, JSONObject(call).toString())
      putExtra(EXTRA_ACTION, action)
    }

  fun show(ctx: Context, call: Map<String, String>) {
    val callId = call["callId"] ?: return
    ensureChannel(ctx)
    val id = notificationId(callId)
    val pi = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val answer = launch(ctx, call, "answer")?.let { PendingIntent.getActivity(ctx, id, it, pi) } ?: return
    val ring = launch(ctx, call, "ring")?.let { PendingIntent.getActivity(ctx, id + 1, it, pi) } ?: return
    val decline = PendingIntent.getBroadcast(
      ctx, id + 2,
      Intent(ctx, CallActionReceiver::class.java).setAction(ACTION_DECLINE).putExtra("callId", callId), pi,
    )
    val door = call["doorName"].takeUnless { it.isNullOrBlank() } ?: "Домофон"
    val title = if (call["test"] == "1") "Тест: $door" else door
    val caller = Person.Builder().setName(title).setImportant(true).build()
    val n = NotificationCompat.Builder(ctx, CHANNEL)
      .setSmallIcon(ctx.applicationInfo.icon)
      .setContentTitle(title)
      .setContentText("Звонят в домофон")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setTimeoutAfter(60_000)
      .setContentIntent(ring)
      .setFullScreenIntent(ring, true)
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer))
      .build()
    n.flags = n.flags or Notification.FLAG_INSISTENT  // мелодия играет, пока не ответят
    ctx.getSystemService(NotificationManager::class.java).notify(id, n)
  }

  fun cancel(ctx: Context, callId: String) {
    ctx.getSystemService(NotificationManager::class.java).cancel(notificationId(callId))
  }

  // ---------- адрес сервера и токен жителя (только для «Отклонить» без запуска приложения) ----------
  fun saveAuth(ctx: Context, api: String, token: String) =
    ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("api", api).putString("token", token).apply()
  fun clearAuth(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()

  fun post(ctx: Context, path: String) {
    val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val api = p.getString("api", null) ?: return
    val token = p.getString("token", null) ?: return
    thread {
      try {
        (URL("$api/api/app/$path").openConnection() as HttpURLConnection).run {
          requestMethod = "POST"; connectTimeout = 10_000; readTimeout = 10_000; doOutput = true
          setRequestProperty("Authorization", "Bearer $token")
          setRequestProperty("Content-Type", "application/json")
          outputStream.use { it.write("{}".toByteArray()) }
          responseCode
          disconnect()
        }
      } catch (_: Exception) {}
    }
  }
}
