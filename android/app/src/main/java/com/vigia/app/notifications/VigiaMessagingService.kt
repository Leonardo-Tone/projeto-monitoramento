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
        val store = SessionStore(applicationContext)
        store.fcmToken = token
        if (store.sessionToken != null && store.paired) {
            serviceScope.launch {
                runCatching { VigiaApiClient(store).updateFcmToken(token) }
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
