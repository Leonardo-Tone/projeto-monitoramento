package com.vigia.app.notifications

import android.app.ActivityManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.vigia.app.MainActivity

data class AlarmPayload(
    val level: String = "normal",
    val eventType: String = "",
    val title: String = "Vigia",
    val body: String = "",
    val productName: String = "",
    val productUrl: String = "",
    val pixCode: String = "",
)

object AlarmDispatcher {
    /**
     * Dispara a notificação/alarme correspondente ao nível.
     * Retorna false caso as notificações do sistema estejam bloqueadas (evitando tocar áudio invisível sem botão de parar).
     */
    fun dispatch(context: Context, payload: AlarmPayload): Boolean {
        NotificationChannels.ensureCreated(context)
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
            return false
        }

        val normalizedLevel = payload.level.lowercase()
        if (normalizedLevel == "extreme") {
            val serviceIntent = Intent(context, ExtremeAlarmService::class.java).apply {
                putExtra(EXTRA_TITLE, payload.title)
                putExtra(EXTRA_BODY, payload.body)
                putExtra(EXTRA_PRODUCT_NAME, payload.productName)
                putExtra(EXTRA_PRODUCT_URL, payload.productUrl)
                putExtra(EXTRA_PIX_CODE, payload.pixCode)
                putExtra(EXTRA_EVENT_TYPE, payload.eventType)
            }
            ContextCompat.startForegroundService(context, serviceIntent)

            // Se o celular estiver desbloqueado com o app aberto, abre imediatamente a tela cheia com o botão "Silenciar"
            if (isAppInForeground(context)) {
                runCatching {
                    val activityIntent = Intent(context, FullScreenAlarmActivity::class.java).apply {
                        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                        putExtra(EXTRA_TITLE, payload.title)
                        putExtra(EXTRA_BODY, payload.body)
                        putExtra(EXTRA_PRODUCT_NAME, payload.productName)
                        putExtra(EXTRA_PRODUCT_URL, payload.productUrl)
                        putExtra(EXTRA_PIX_CODE, payload.pixCode)
                        putExtra(EXTRA_EVENT_TYPE, payload.eventType)
                    }
                    context.startActivity(activityIntent)
                }
            }
            return true
        }

        val notificationId = (System.currentTimeMillis() % Int.MAX_VALUE).toInt().coerceAtLeast(100)
        val channelId = when (normalizedLevel) {
            "strong" -> NotificationChannels.CHANNEL_STRONG
            "persistent" -> NotificationChannels.CHANNEL_PERSISTENT
            else -> NotificationChannels.CHANNEL_NORMAL
        }
        val isOngoing = normalizedLevel == "persistent" || normalizedLevel == "strong"

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val openPending = PendingIntent.getActivity(
            context,
            notificationId,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopOnTapIntent = Intent(context, AlarmActionReceiver::class.java).apply {
            action = AlarmActionReceiver.ACTION_DISMISS_NOTIFICATION
            putExtra(AlarmActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
        }
        val dismissPending = PendingIntent.getBroadcast(
            context,
            notificationId + 1,
            stopOnTapIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val builder = NotificationCompat.Builder(context, channelId)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(payload.title.ifBlank { "Vigia · Alerta" })
            .setContentText(payload.body.ifBlank { payload.productName })
            .setStyle(NotificationCompat.BigTextStyle().bigText(payload.body.ifBlank { payload.productName }))
            .setContentIntent(openPending)
            .setAutoCancel(!isOngoing)
            .setOngoing(isOngoing)
            .setPriority(
                if (normalizedLevel == "strong") NotificationCompat.PRIORITY_HIGH
                else NotificationCompat.PRIORITY_DEFAULT,
            )

        if (isOngoing) {
            builder.addAction(0, "Dispensar", dismissPending)
        }

        if (payload.pixCode.isNotBlank()) {
            val copyIntent = Intent(context, AlarmActionReceiver::class.java).apply {
                action = AlarmActionReceiver.ACTION_COPY_PIX
                putExtra(EXTRA_PIX_CODE, payload.pixCode)
                putExtra(AlarmActionReceiver.EXTRA_NOTIFICATION_ID, notificationId)
            }
            val copyPending = PendingIntent.getBroadcast(
                context,
                notificationId + 2,
                copyIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(0, "Copiar PIX", copyPending)
        }

        val manager = context.getSystemService(NotificationManager::class.java)
        manager?.notify(notificationId, builder.build())
        return true
    }

    fun stopExtremeAlarm(context: Context) {
        runCatching {
            context.startService(
                Intent(context, ExtremeAlarmService::class.java).apply {
                    action = ExtremeAlarmService.ACTION_STOP
                },
            )
        }
        runCatching {
            context.stopService(Intent(context, ExtremeAlarmService::class.java))
        }
        runCatching {
            context.getSystemService(NotificationManager::class.java)
                ?.cancel(ExtremeAlarmService.FOREGROUND_NOTIFICATION_ID)
        }
    }

    private fun isAppInForeground(context: Context): Boolean {
        val am = context.getSystemService(ActivityManager::class.java) ?: return false
        val processes = am.runningAppProcesses ?: return false
        val pkg = context.packageName
        return processes.any {
            it.processName == pkg &&
                it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        }
    }

    const val EXTRA_TITLE = "extra_title"
    const val EXTRA_BODY = "extra_body"
    const val EXTRA_PRODUCT_NAME = "extra_product_name"
    const val EXTRA_PRODUCT_URL = "extra_product_url"
    const val EXTRA_PIX_CODE = "extra_pix_code"
    const val EXTRA_EVENT_TYPE = "extra_event_type"
}
