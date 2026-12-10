package com.vigia.app.data

import androidx.compose.runtime.Immutable
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

@Immutable
@Serializable
data class UserProfile(
    val id: String = "",
    val email: String = "",
    val name: String = "",
    val picture: String = "",
    val role: String = "user",
)

@Serializable
data class AuthExchangeResponse(
    val sessionToken: String,
    val expiresAt: String = "",
    val deviceType: String = "android",
    val paired: Boolean = false,
    val user: UserProfile,
)

@Serializable
data class MeResponse(
    val user: UserProfile,
    val deviceType: String = "android",
    val paired: Boolean = false,
)

@Serializable
data class QrPayload(
    val v: Int = 1,
    val vpsUrl: String,
    val token: String,
)

@Serializable
data class PairedDevice(
    val deviceId: String = "",
    val pcId: String = "",
    val deviceName: String = "",
    val platform: String = "android",
    val createdAt: String = "",
)

@Serializable
data class PairResponse(
    val ok: Boolean = false,
    val paired: Boolean = false,
    val device: PairedDevice? = null,
)

@Immutable
@Serializable
data class ProductItem(
    val id: String,
    val store: String,
    val url: String,
    val name: String = "",
    val title: String? = null,
    val imageUrl: String? = null,
    val target: Double? = null,
    val quantity: Int = 1,
    val alert: Boolean = false,
    val auto: Boolean = false,
    val priority: Boolean = false,
    val expectedSellerId: String? = null,
    val notificationLevel: String = "inherit",
)

@Immutable
@Serializable
data class PurchaseSettings(
    val enabled: Boolean = false,
    val freeShippingOnly: Boolean = false,
    val maxShippingCents: Long? = null,
    val includeShipping: Boolean = false,
    val paymentMethod: String = "pix",
    val cardLastFour: String? = null,
)

@Immutable
@Serializable
data class AmazonSettings(
    val onlyAmazon: Boolean = false,
    val purchase: PurchaseSettings = PurchaseSettings(),
)

@Immutable
@Serializable
data class MlSettings(
    val requireReputation: Boolean = false,
    val minReputation: String = "5_green",
    val requireLeader: Boolean = false,
    val minLeader: String = "silver",
    val matchMode: String = "all",
    val purchase: PurchaseSettings = PurchaseSettings(),
)

@Immutable
@Serializable
data class MonitoringSettings(
    val intervalSeconds: Int = 30,
)

@Immutable
@Serializable
data class NotificationsSettings(
    val levels: Map<String, String> = mapOf(
        "ALVO_ATINGIDO" to "extreme",
        "PIX_GERADO" to "extreme",
        "COMPRA_REALIZADA" to "strong",
        "DISPONIBILIDADE_CONFIRMADA" to "persistent",
        "PERFIL_SESSAO_EXPIRADA" to "normal",
    ),
)

@Immutable
@Serializable
data class VigiaSettings(
    val amazon: AmazonSettings = AmazonSettings(),
    val ml: MlSettings = MlSettings(),
    val monitoring: MonitoringSettings = MonitoringSettings(),
    val notifications: NotificationsSettings = NotificationsSettings(),
)

@Serializable
data class UserDataResponse(
    val exists: Boolean = false,
    val products: List<ProductItem> = emptyList(),
    val settings: VigiaSettings? = null,
    val version: Int = 0,
    val updatedAt: String? = null,
)

@Serializable
data class SaveUserDataResponse(
    val ok: Boolean = false,
    val version: Int = 0,
    val updatedAt: String? = null,
)

@Immutable
@Serializable
data class RuntimeProductState(
    val productId: String,
    val title: String? = null,
    val imageUrl: String? = null,
    val price: Double? = null,
    val available: Boolean? = null,
    val eligible: Boolean? = null,
    val seller: String? = null,
    val sellerId: String? = null,
    val delivery: String? = null,
    val freight: Double? = null,
    val reputationLevel: String? = null,
    val powerSellerStatus: String? = null,
    val eligibilityReason: String? = null,
    val error: String? = null,
    val observation: String? = null,
    val lastCheckedAt: String? = null,
    val reportedByPcId: String = "",
    val updatedAt: String? = null,
)

@Serializable
data class SseRuntimeUpdatedEvent(
    val pcId: String = "",
    val deltas: List<RuntimeProductState> = emptyList(),
)

@Serializable
data class SsePcsUpdatedEvent(
    val pcs: List<PcDevice> = emptyList(),
)

@Immutable
@Serializable
data class ShopStatusInfo(
    val status: String = "stopped",
    val message: String = "",
)

@Immutable
@Serializable
data class PcDevice(
    val pcId: String,
    val name: String = "",
    val appVersion: String = "",
    val profilesStatus: Map<String, String> = emptyMap(),
    val lastCycleAt: Map<String, String> = emptyMap(),
    val monitoringRunning: Boolean = false,
    val shopsStatus: Map<String, ShopStatusInfo> = emptyMap(),
    val online: Boolean = false,
    val lastSeenAt: String? = null,
)

@Immutable
@Serializable
data class MonitoringSlot(
    val pcId: String,
    val name: String = "",
    val slotIndex: Int = 0,
    val offsetMs: Long = 0,
)

@Immutable
@Serializable
data class MonitoringSchedule(
    val running: Boolean = false,
    val intervalSeconds: Int = 30,
    val intervalMs: Long = 30_000,
    val epochMs: Long = 0,
    val activePcCount: Int = 0,
    val effectiveIntervalMs: Long = 30_000,
    val slots: List<MonitoringSlot> = emptyList(),
)

@Immutable
@Serializable
data class NotificationEventItem(
    val eventId: String,
    val productId: String? = null,
    val eventType: String,
    val createdAt: String = "",
    val payload: JsonObject? = null,
)

@Immutable
@Serializable
data class PurchaseClaimItem(
    val claimId: String,
    val productId: String,
    val pcId: String = "",
    val status: String,
    val details: JsonObject? = null,
    val createdAt: String = "",
    val finishedAt: String? = null,
)

@Immutable
@Serializable
data class PurchaseOrderLine(
    val productId: String = "",
    val itemId: String? = null,
    val code: String? = null,
    val name: String = "",
    val url: String = "",
    val quantity: Int = 1,
    val unitCents: Long? = null,
)

@Immutable
@Serializable
data class PurchaseOrderEntry(
    val id: String,
    val pcId: String = "",
    val store: String = "",
    val status: String = "",
    val createdAt: String = "",
    val updatedAt: String = "",
    val items: List<PurchaseOrderLine> = emptyList(),
    val payment: String? = null,
    val paid: Boolean = false,
    val code: String? = null,
    val subtotalCents: Long? = null,
    val shippingCents: Long? = null,
    val totalCents: Long? = null,
    val message: String = "",
)

@Immutable
@Serializable
data class AvailabilityHistoryProduct(
    val id: String = "",
    val store: String = "",
    val name: String? = null,
    val title: String? = null,
    val code: String? = null,
    val url: String? = null,
    val price: Double? = null,
    val freight: Double? = null,
    val seller: String? = null,
    val sellerId: String? = null,
    val delivery: String? = null,
    val reputationLevel: String? = null,
    val powerSellerStatus: String? = null,
    val quantity: Int? = null,
    val target: Double? = null,
)

@Immutable
@Serializable
data class AvailabilityHistoryEntry(
    val id: String,
    val type: String = "DISPONIBILIDADE_CONFIRMADA",
    val productId: String = "",
    val at: String = "",
    val product: AvailabilityHistoryProduct = AvailabilityHistoryProduct(),
)

@Serializable
data class AvailabilityHistoryResponse(
    val entries: List<AvailabilityHistoryEntry> = emptyList(),
)

@Serializable
data class RuntimeStateResponse(
    val runtime: List<RuntimeProductState> = emptyList(),
    val pcs: List<PcDevice> = emptyList(),
    val monitoring: MonitoringSchedule = MonitoringSchedule(),
    val recentEvents: List<NotificationEventItem> = emptyList(),
    val recentPurchases: List<PurchaseClaimItem> = emptyList(),
    val purchaseOrders: List<PurchaseOrderEntry> = emptyList(),
)

@Immutable
@Serializable
data class TestNotificationResponse(
    val ok: Boolean = false,
    val scheduled: Boolean = false,
    val mode: String = "local_fallback",
    val level: String = "normal",
    val delaySeconds: Int = 0,
    val fireAt: String? = null,
    val reason: String? = null,
)

@Immutable
@Serializable
data class UpdateManifest(
    val available: Boolean = false,
    val platform: String = "android",
    val version: String? = null,
    val minSupportedVersion: String? = null,
    val filename: String? = null,
    val sha256: String? = null,
    val notes: String? = null,
)

data class UpdateEvaluation(
    val hasUpdate: Boolean,
    val forceRequired: Boolean,
)

object UpdatePolicyUtils {
    fun evaluate(currentVersion: String, manifest: UpdateManifest): UpdateEvaluation {
        val latest = manifest.version?.trim().orEmpty()
        val hasUpdate = manifest.available &&
            latest.isNotEmpty() &&
            SemverUtils.compareSemver(latest, currentVersion) > 0
        val minSupported = manifest.minSupportedVersion?.trim().orEmpty()
        val belowMin = minSupported.isNotEmpty() &&
            SemverUtils.compareSemver(currentVersion, minSupported) < 0
        // Só força bloqueio se houver uma versão mais nova instalável no manifesto
        return UpdateEvaluation(
            hasUpdate = hasUpdate,
            forceRequired = hasUpdate && belowMin,
        )
    }
}

@Serializable
data class ApiErrorResponse(
    val error: String? = null,
    val code: String? = null,
)

object StoreDetector {
    private val urlRegex = Regex("""https://[^\s"'<>]+""", RegexOption.IGNORE_CASE)

    fun extractFirstHttpsUrl(rawText: String?): String? {
        if (rawText.isNullOrBlank()) return null
        return urlRegex.find(rawText)?.value?.trimEnd('.', ',', ';', ')')
    }

    fun detectStoreFromUrl(url: String): String? {
        val host = runCatching { java.net.URI(url.trim()).host?.lowercase() }.getOrNull() ?: return null
        return when {
            host == "amazon.com.br" || host.endsWith(".amazon.com.br") || host == "a.co" -> "amazon"
            host == "mercadolivre.com.br" || host.endsWith(".mercadolivre.com.br") || host == "meli.la" -> "ml"
            else -> null
        }
    }

    private val amazonAsinRegex = Regex("""/(?:dp|gp/product|gp/aw/d)/([A-Z0-9]{10})(?:[/?#]|$)""", RegexOption.IGNORE_CASE)
    private val mlItemIdRegex = Regex("""item_id(?:=|%3A|:)(MLB\d+)""", RegexOption.IGNORE_CASE)
    private val mlPathCodeRegex = Regex("""/(MLB)-?(\d+)""", RegexOption.IGNORE_CASE)

    fun extractProductCode(store: String, url: String): String? {
        val trimmed = url.trim()
        if (store == "amazon") {
            return amazonAsinRegex.find(trimmed)?.groupValues?.getOrNull(1)?.uppercase()
        }
        if (store == "ml") {
            val fromItemId = mlItemIdRegex.find(trimmed)?.groupValues?.getOrNull(1)
            if (!fromItemId.isNullOrEmpty()) return fromItemId.uppercase()
            val num = mlPathCodeRegex.find(trimmed)?.groupValues?.getOrNull(2)
            if (!num.isNullOrEmpty()) return "MLB$num"
        }
        return null
    }
}

object SemverUtils {
    fun compareSemver(a: String?, b: String?): Int {
        val pa = (a ?: "0.0.0").trim().removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        val pb = (b ?: "0.0.0").trim().removePrefix("v").split(".").map { it.toIntOrNull() ?: 0 }
        val len = maxOf(pa.size, pb.size, 3)
        for (i in 0 until len) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va > vb) return 1
            if (va < vb) return -1
        }
        return 0
    }
}

object PkceUtils {
    fun s256Challenge(verifier: String): String {
        val digest = java.security.MessageDigest.getInstance("SHA-256")
            .digest(verifier.toByteArray(Charsets.US_ASCII))
        return java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }
}

object NotificationTestUtils {
    fun clampDelaySeconds(seconds: Int): Int = seconds.coerceIn(0, 30)

    fun levelLabel(level: String): String = when (level.lowercase()) {
        "normal" -> "Normal"
        "persistent" -> "Persistente"
        "strong" -> "Forte"
        "extreme" -> "Extremo (chamada)"
        else -> level
    }

    fun levelDescription(level: String): String = when (level.lowercase()) {
        "normal" -> "Notificação simples — sai ao deslizar."
        "persistent" -> "Notificação fixa — toque em Dispensar na barra para fechar."
        "strong" -> "Alerta forte — vibração reforçada e destaque no topo."
        else -> "Alarme extremo nível chamada (para automaticamente em 35s ou ao tocar em Silenciar)."
    }
}
