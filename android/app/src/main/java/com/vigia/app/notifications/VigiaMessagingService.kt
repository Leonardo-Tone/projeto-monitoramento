package com.vigia.app.notifications

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.vigia.app.data.SessionStore
import com.vigia.app.data.VigiaApiClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class VigiaMessagingService : FirebaseMessagingService() {
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onNewToken(token: String) {
        super.onNewToken(token)
        serviceScope.launch {
            val store = SessionStore.getInstance(applicationContext)
            store.ensureLoaded()
            store.fcmToken = token
            if (store.sessionToken != null && store.paired) {
                runCatching { VigiaApiClient(applicationContext, store).updateFcmToken(token) }
            }
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val data = message.data
        if (data.isEmpty()) return
        AlarmDispatcher.dispatch(
            applicationContext,
            AlarmPayload(
                level = data["level"] ?: "normal",
                eventType = data["eventType"].orEmpty(),
                title = data["title"].orEmpty().ifBlank { "Vigia · Alerta" },
                body = data["body"].orEmpty(),
                productName = data["productName"].orEmpty(),
                productUrl = data["productUrl"].orEmpty(),
                pixCode = data["pixCode"].orEmpty(),
            ),
        )
    }
}
