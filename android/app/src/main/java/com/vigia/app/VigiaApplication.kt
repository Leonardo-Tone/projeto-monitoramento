package com.vigia.app

import android.app.Application
import com.vigia.app.notifications.NotificationChannels

class VigiaApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        NotificationChannels.ensureCreated(this)
    }
}
