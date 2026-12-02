package com.vigia.app.notifications

import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.widget.Toast

class AlarmActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_STOP_EXTREME -> {
                AlarmDispatcher.stopExtremeAlarm(context)
            }
            ACTION_DISMISS_NOTIFICATION -> {
                val id = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
                if (id > 0) {
                    context.getSystemService(NotificationManager::class.java)?.cancel(id)
                }
            }
            ACTION_COPY_PIX -> {
                val pix = intent.getStringExtra(AlarmDispatcher.EXTRA_PIX_CODE).orEmpty()
                if (pix.isNotBlank()) {
                    val clipboard = context.getSystemService(ClipboardManager::class.java)
                    clipboard?.setPrimaryClip(ClipData.newPlainText("PIX Vigia", pix))
                    Toast.makeText(context, "Código PIX copiado!", Toast.LENGTH_SHORT).show()
                }
                val id = intent.getIntExtra(EXTRA_NOTIFICATION_ID, -1)
                if (id > 0) {
                    context.getSystemService(NotificationManager::class.java)?.cancel(id)
                }
            }
        }
    }

    companion object {
        const val ACTION_STOP_EXTREME = "com.vigia.app.ACTION_STOP_EXTREME"
        const val ACTION_DISMISS_NOTIFICATION = "com.vigia.app.ACTION_DISMISS_NOTIFICATION"
        const val ACTION_COPY_PIX = "com.vigia.app.ACTION_COPY_PIX"
        const val EXTRA_NOTIFICATION_ID = "extra_notification_id"
    }
}
