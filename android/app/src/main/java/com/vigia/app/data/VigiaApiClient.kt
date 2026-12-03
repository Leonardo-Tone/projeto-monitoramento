package com.vigia.app.data

import android.content.Context
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.CacheControl
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import java.net.URLEncoder

class ApiException(
    val statusCode: Int,
    override val message: String,
    val code: String? = null,
) : IOException(message)

class VigiaApiClient(
    context: Context,
    private val sessionStore: SessionStore = SessionStore.getInstance(context),
) {
    val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = true
    }

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val client = HttpClients.apiClient(context)
    private val sseClient = HttpClients.sseClient
    private val downloadClient = HttpClients.downloadClient

    fun buildGoogleLoginUrl(): String {
        val oauthParams = sessionStore.issueOAuthState()
        val callback = URLEncoder.encode("vigia://auth/callback?local_state=${oauthParams.state}", "UTF-8")
        val challenge = URLEncoder.encode(oauthParams.codeChallenge, "UTF-8")
        return "${sessionStore.vpsUrl}/auth/google/start?callback=$callback&client_challenge=$challenge&client_challenge_method=S256"
    }

    private suspend fun executeJson(
        path: String,
        method: String = "GET",
        bodyJson: String? = null,
        auth: Boolean = true,
    ): String = withContext(Dispatchers.IO) {
        val baseUrl = sessionStore.vpsUrl
        val builder = Request.Builder().url("$baseUrl$path")
        if (auth) {
            val token = sessionStore.sessionToken
                ?: throw ApiException(401, "Sessão não autenticada.")
            builder.header("Authorization", "Bearer $token")
        }
        when (method) {
            "GET" -> builder.get()
            "DELETE" -> builder.delete(bodyJson?.toRequestBody(jsonMediaType))
            "PUT" -> builder.put((bodyJson ?: "{}").toRequestBody(jsonMediaType))
            "PATCH" -> builder.patch((bodyJson ?: "{}").toRequestBody(jsonMediaType))
            else -> builder.post((bodyJson ?: "{}").toRequestBody(jsonMediaType))
        }
        client.newCall(builder.build()).execute().use { response ->
            val raw = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val err = runCatching { json.decodeFromString<ApiErrorResponse>(raw) }.getOrNull()
                if (response.code == 401 && auth) {
                    sessionStore.clearSession()
                }
                throw ApiException(
                    statusCode = response.code,
                    message = err?.error ?: "Erro HTTP ${response.code} no servidor VPS.",
                    code = err?.code,
                )
            }
            raw
        }
    }

    suspend fun exchangeAuthCode(code: String, clientVerifier: String? = null): AuthExchangeResponse {
        val payload = buildJsonObject {
            put("code", code)
            put("deviceLabel", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
            put("deviceType", "android")
            if (!clientVerifier.isNullOrBlank()) put("clientVerifier", clientVerifier)
        }
        val raw = executeJson("/api/auth/exchange", method = "POST", bodyJson = payload.toString(), auth = false)
        return json.decodeFromString(raw)
    }

    suspend fun getMe(): MeResponse {
        val raw = executeJson("/api/me")
        return json.decodeFromString(raw)
    }

    suspend fun pairDevice(token: String, fcmToken: String?): PairResponse {
        val payload = buildJsonObject {
            put("token", token)
            put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}".trim())
            put("platform", "android")
            if (!fcmToken.isNullOrBlank()) put("fcmToken", fcmToken)
        }
        val raw = executeJson("/api/devices/pair", method = "POST", bodyJson = payload.toString())
        return json.decodeFromString(raw)
    }

    suspend fun updateFcmToken(fcmToken: String) {
        val payload = buildJsonObject { put("fcmToken", fcmToken) }
        executeJson("/api/devices/fcm-token", method = "PUT", bodyJson = payload.toString())
    }

    suspend fun getUserData(): UserDataResponse {
        val raw = executeJson("/api/user/data")
        return json.decodeFromString(raw)
    }

    suspend fun saveUserData(
        products: List<ProductItem>,
        settings: VigiaSettings,
        baseVersion: Int? = null,
    ): SaveUserDataResponse {
        val payload = buildJsonObject {
            put("products", json.parseToJsonElement(json.encodeToString(products)))
            put("settings", json.parseToJsonElement(json.encodeToString(settings)))
            if (baseVersion != null) put("baseVersion", baseVersion)
        }
        val raw = executeJson("/api/user/data", method = "PUT", bodyJson = payload.toString())
        return json.decodeFromString(raw)
    }

    suspend fun getRuntimeState(): RuntimeStateResponse {
        val raw = executeJson("/api/runtime/state")
        return json.decodeFromString(raw)
    }

    suspend fun getAvailabilityHistory(productId: String? = null, limit: Int = 250): AvailabilityHistoryResponse {
        val query = buildList {
            if (!productId.isNullOrBlank()) add("productId=${URLEncoder.encode(productId, "UTF-8")}")
            add("limit=$limit")
        }.joinToString("&")
        val raw = executeJson("/api/availability-history?$query")
        return json.decodeFromString(raw)
    }

    suspend fun controlMonitoring(
        action: String? = null,
        intervalSeconds: Int? = null,
    ): MonitoringSchedule {
        val payload = buildJsonObject {
            if (action != null) put("action", action)
            if (intervalSeconds != null) put("intervalSeconds", intervalSeconds)
        }
        val raw = executeJson("/api/monitoring/control", method = "POST", bodyJson = payload.toString())
        return json.decodeFromString(raw)
    }

    suspend fun getLatestAndroidUpdate(): UpdateManifest {
        val raw = executeJson("/api/updates/latest?platform=android")
        return json.decodeFromString(raw)
    }

    suspend fun scheduleTestNotification(level: String, delaySeconds: Int): TestNotificationResponse {
        val payload = buildJsonObject {
            put("level", level)
            put("delaySeconds", NotificationTestUtils.clampDelaySeconds(delaySeconds))
        }
        val raw = executeJson("/api/notifications/test", method = "POST", bodyJson = payload.toString())
        return json.decodeFromString(raw)
    }

    suspend fun cancelScheduledTestNotification() {
        runCatching { executeJson("/api/notifications/test", method = "DELETE") }
    }

    suspend fun downloadApk(
        filename: String,
        targetFile: File,
        onProgress: (downloadedBytes: Long, totalBytes: Long) -> Unit = { _, _ -> },
    ): File = withContext(Dispatchers.IO) {
        val token = sessionStore.sessionToken ?: throw ApiException(401, "Sessão não autenticada.")
        val encoded = URLEncoder.encode(filename, "UTF-8").replace("+", "%20")
        val request = Request.Builder()
            .url("${sessionStore.vpsUrl}/api/updates/download/$encoded")
            .header("Authorization", "Bearer $token")
            .header("Accept-Encoding", "identity")
            .cacheControl(CacheControl.FORCE_NETWORK)
            .get()
            .build()
        val partFile = File(targetFile.parentFile, "${targetFile.name}.part")
        downloadClient.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw ApiException(response.code, "Falha ao baixar APK (HTTP ${response.code}).")
            }
            val body = response.body ?: throw ApiException(500, "Resposta vazia ao baixar APK.")
            val totalBytes = body.contentLength()
            targetFile.parentFile?.mkdirs()
            if (partFile.exists()) partFile.delete()
            var downloaded = 0L
            body.byteStream().use { input ->
                partFile.outputStream().use { output ->
                    val buffer = ByteArray(16 * 1024)
                    var lastEmitMs = 0L
                    onProgress(0L, totalBytes)
                    while (true) {
                        val read = input.read(buffer)
                        if (read == -1) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        val now = System.currentTimeMillis()
                        if (now - lastEmitMs >= 80L) {
                            onProgress(downloaded, totalBytes)
                            lastEmitMs = now
                        }
                    }
                    output.flush()
                    onProgress(downloaded, totalBytes)
                }
            }
            if (totalBytes > 0L && downloaded != totalBytes) {
                partFile.delete()
                throw IOException("Download incompleto ($downloaded de $totalBytes bytes). Tente novamente.")
            }
            if (targetFile.exists()) targetFile.delete()
            if (!partFile.renameTo(targetFile)) {
                partFile.copyTo(targetFile, overwrite = true)
                partFile.delete()
            }
        }
        targetFile
    }

    suspend fun logout() {
        runCatching { executeJson("/api/auth/logout", method = "POST") }
        sessionStore.clearSession()
    }

    fun openSseStream(
        onEvent: (eventName: String, data: String) -> Unit,
        onClosed: () -> Unit,
        onAuthError: (statusCode: Int) -> Unit = {},
    ): Call? {
        val token = sessionStore.sessionToken ?: return null
        val request = Request.Builder()
            .url("${sessionStore.vpsUrl}/api/events/stream")
            .header("Authorization", "Bearer $token")
            .header("Accept", "text/event-stream")
            .get()
            .build()
        val call = sseClient.newCall(request)
        call.enqueue(object : okhttp3.Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (!call.isCanceled()) onClosed()
            }

            override fun onResponse(call: Call, response: okhttp3.Response) {
                response.use { res ->
                    if (!res.isSuccessful) {
                        if (res.code == 401) {
                            sessionStore.clearSession()
                            onAuthError(401)
                            return
                        }
                        if (res.code == 403) {
                            sessionStore.paired = false
                            onAuthError(403)
                            return
                        }
                        onClosed()
                        return
                    }
                    val source = res.body?.source() ?: run {
                        onClosed()
                        return
                    }
                    var eventName = "message"
                    val dataBuilder = StringBuilder()
                    try {
                        while (!source.exhausted()) {
                            val line = source.readUtf8Line() ?: break
                            when {
                                line.isEmpty() -> {
                                    if (dataBuilder.isNotEmpty()) {
                                        onEvent(eventName, dataBuilder.toString())
                                        dataBuilder.setLength(0)
                                        eventName = "message"
                                    }
                                }
                                line.startsWith(":") -> Unit
                                line.startsWith("event:") -> eventName = line.removePrefix("event:").trim()
                                line.startsWith("data:") -> {
                                    if (dataBuilder.isNotEmpty()) dataBuilder.append('\n')
                                    dataBuilder.append(line.removePrefix("data:").trim())
                                }
                            }
                        }
                    } catch (_: Exception) {
                        // Stream encerrada
                    } finally {
                        onClosed()
                    }
                }
            }
        })
        return call
    }
}
