package com.vigia.app.notifications

import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class ExtremeAlarmService : Service() {
    private var mediaPlayer: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val autoStopRunnable = Runnable {
        stopAlarmAndSelf()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopAlarmAndSelf()
            return START_NOT_STICKY
        }

        NotificationChannels.ensureCreated(this)

        val title = intent?.getStringExtra(AlarmDispatcher.EXTRA_TITLE).orEmpty().ifBlank { "Vigia · Alarme Extremo" }
        val body = intent?.getStringExtra(AlarmDispatcher.EXTRA_BODY).orEmpty()
        val productName = intent?.getStringExtra(AlarmDispatcher.EXTRA_PRODUCT_NAME).orEmpty()
        val productUrl = intent?.getStringExtra(AlarmDispatcher.EXTRA_PRODUCT_URL).orEmpty()
        val pixCode = intent?.getStringExtra(AlarmDispatcher.EXTRA_PIX_CODE).orEmpty()
        val eventType = intent?.getStringExtra(AlarmDispatcher.EXTRA_EVENT_TYPE).orEmpty()

        val fullScreenIntent = Intent(this, FullScreenAlarmActivity::class.java).apply {
            this.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(AlarmDispatcher.EXTRA_TITLE, title)
            putExtra(AlarmDispatcher.EXTRA_BODY, body)
            putExtra(AlarmDispatcher.EXTRA_PRODUCT_NAME, productName)
            putExtra(AlarmDispatcher.EXTRA_PRODUCT_URL, productUrl)
            putExtra(AlarmDispatcher.EXTRA_PIX_CODE, pixCode)
            putExtra(AlarmDispatcher.EXTRA_EVENT_TYPE, eventType)
        }
        val fullScreenPending = PendingIntent.getActivity(
            this,
            9001,
            fullScreenIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val stopIntent = Intent(this, AlarmActionReceiver::class.java).apply {
            action = AlarmActionReceiver.ACTION_STOP_EXTREME
        }
        val stopPending = PendingIntent.getBroadcast(
            this,
            9002,
            stopIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(this, NotificationChannels.CHANNEL_EXTREME)
            .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
            .setContentTitle(title)
            .setContentText(body.ifBlank { productName.ifBlank { "Toque para silenciar o alerta" } })
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setOngoing(true)
            .setAutoCancel(true)
            .setTimeoutAfter(MAX_ALARM_DURATION_MS)
            .setFullScreenIntent(fullScreenPending, true)
            .setContentIntent(fullScreenPending)
            .addAction(0, "Silenciar alarme", stopPending)
            .build()

        startForeground(FOREGROUND_NOTIFICATION_ID, notification)
        _isRunning.value = true
        startAlarmAudioAndVibration()

        // Trava de segurança absoluta: nunca toca por mais de 35 segundos seguidos
        mainHandler.removeCallbacks(autoStopRunnable)
        mainHandler.postDelayed(autoStopRunnable, MAX_ALARM_DURATION_MS)

        return START_NOT_STICKY
    }

    private fun startAlarmAudioAndVibration() {
        stopAlarmAudioAndVibration()
        runCatching {
            val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            mediaPlayer = MediaPlayer().apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                setDataSource(this@ExtremeAlarmService, uri)
                isLooping = true
                prepare()
                start()
            }
        }
        runCatching {
            vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                getSystemService(VibratorManager::class.java)?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(VIBRATOR_SERVICE) as? Vibrator
            }
            val pattern = longArrayOf(0, 650, 350, 650, 350)
            vibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
        }
    }

    private fun stopAlarmAudioAndVibration() {
        mainHandler.removeCallbacks(autoStopRunnable)
        runCatching {
            mediaPlayer?.let { mp ->
                if (mp.isPlaying) mp.stop()
                mp.release()
            }
        }
        mediaPlayer = null
        runCatching { vibrator?.cancel() }
        _isRunning.value = false
    }

    private fun stopAlarmAndSelf() {
        stopAlarmAudioAndVibration()
        runCatching { stopForeground(STOP_FOREGROUND_REMOVE) }
        stopSelf()
    }

    override fun onDestroy() {
        stopAlarmAudioAndVibration()
        super.onDestroy()
    }

    companion object {
        const val FOREGROUND_NOTIFICATION_ID = 9901
        const val ACTION_STOP = "com.vigia.app.EXTREME_ALARM_STOP"
        const val MAX_ALARM_DURATION_MS = 35_000L

        private val _isRunning = MutableStateFlow(false)
        val isRunning: StateFlow<Boolean> = _isRunning.asStateFlow()
    }
}
