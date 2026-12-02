package com.vigia.app.notifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build

object NotificationChannels {
    const val CHANNEL_NORMAL = "vigia_normal"
    const val CHANNEL_PERSISTENT = "vigia_persistent"
    const val CHANNEL_STRONG = "vigia_strong"
    const val CHANNEL_EXTREME = "vigia_extreme"

    fun ensureCreated(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return

        val normal = NotificationChannel(
            CHANNEL_NORMAL,
            "Vigia · Normal",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Avisos informativos e status de sessão."
        }

        val persistent = NotificationChannel(
            CHANNEL_PERSISTENT,
            "Vigia · Persistente",
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = "Notificações fixas que permanecem até serem dispensadas."
        }

        val strong = NotificationChannel(
            CHANNEL_STRONG,
            "Vigia · Forte",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Alertas de alta prioridade com vibração reforçada."
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 400, 200, 400, 200, 600)
        }

        val alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
        val alarmAudio = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_ALARM)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build()

        val extreme = NotificationChannel(
            CHANNEL_EXTREME,
            "Vigia · Alarme Extremo",
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = "Alarme contínuo em tela cheia (nível chamada) para alvo atingido e PIX."
            setBypassDnd(true)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 700, 300, 700, 300, 700)
            setSound(alarmSound, alarmAudio)
        }

        manager.createNotificationChannels(listOf(normal, persistent, strong, extreme))
    }
}
