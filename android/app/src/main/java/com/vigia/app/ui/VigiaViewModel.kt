package com.vigia.app.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.google.firebase.messaging.FirebaseMessaging
import com.vigia.app.BuildConfig
import com.vigia.app.data.ApiException
import com.vigia.app.data.ApkUpdater
import com.vigia.app.data.MonitoringSchedule
import com.vigia.app.data.NotificationEventItem
import com.vigia.app.data.PcDevice
import com.vigia.app.data.ProductItem
import com.vigia.app.data.PurchaseClaimItem
import com.vigia.app.data.QrPayload
import com.vigia.app.data.RuntimeProductState
import com.vigia.app.data.SessionStore
import com.vigia.app.data.StoreDetector
import com.vigia.app.data.UpdateManifest
import com.vigia.app.data.UserProfile
import com.vigia.app.data.VigiaApiClient
import com.vigia.app.data.VigiaSettings
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.Call
import java.io.File
import java.util.UUID

data class VigiaUiState(
    val loading: Boolean = false,
    val vpsUrl: String = BuildConfig.DEFAULT_VPS_URL,
    val authenticated: Boolean = false,
    val paired: Boolean = false,
    val user: UserProfile? = null,
    val products: List<ProductItem> = emptyList(),
    val runtimeByProductId: Map<String, RuntimeProductState> = emptyMap(),
    val settings: VigiaSettings = VigiaSettings(),
    val dataVersion: Int = 0,
    val pcs: List<PcDevice> = emptyList(),
    val monitoring: MonitoringSchedule = MonitoringSchedule(),
    val recentEvents: List<NotificationEventItem> = emptyList(),
    val recentPurchases: List<PurchaseClaimItem> = emptyList(),
    val incomingShareUrl: String? = null,
    val availableUpdate: UpdateManifest? = null,
    val statusMessage: String? = null,
    val errorMessage: String? = null,
)

class VigiaViewModel(application: Application) : AndroidViewModel(application) {
    private val sessionStore = SessionStore(application)
    val api = VigiaApiClient(sessionStore)

    private val _uiState = MutableStateFlow(
        VigiaUiState(
            vpsUrl = sessionStore.vpsUrl,
            authenticated = sessionStore.sessionToken != null,
            paired = sessionStore.paired,
            user = sessionStore.userEmail?.let { UserProfile(email = it, name = sessionStore.userName.orEmpty()) },
        ),
    )
    val uiState: StateFlow<VigiaUiState> = _uiState.asStateFlow()

    private var sseCall: Call? = null
    private var sseReconnectJob: Job? = null

    init {
        if (sessionStore.sessionToken != null) {
            bootstrapSession()
        }
    }

    fun updateVpsUrl(newUrl: String) {
        val cleaned = newUrl.trim().trimEnd('/')
        val uri = runCatching { java.net.URI(cleaned) }.getOrNull()
        val valid = uri != null &&
            uri.scheme.equals("https", ignoreCase = true) &&
            !uri.host.isNullOrBlank() &&
            uri.userInfo == null &&
            uri.rawQuery == null &&
            uri.rawFragment == null &&
            (uri.rawPath.isNullOrEmpty() || uri.rawPath == "/")
        if (valid) {
            sessionStore.vpsUrl = cleaned
            _uiState.update { it.copy(vpsUrl = cleaned, errorMessage = null) }
        } else {
            _uiState.update { it.copy(errorMessage = "Informe uma URL HTTPS válida (sem credenciais ou caminho extra).") }
        }
    }

    fun clearMessages() {
        _uiState.update { it.copy(errorMessage = null, statusMessage = null) }
    }

    fun setIncomingShareText(rawText: String?) {
        val url = StoreDetector.extractFirstHttpsUrl(rawText) ?: return
        if (StoreDetector.detectStoreFromUrl(url) != null) {
            _uiState.update { it.copy(incomingShareUrl = url) }
        } else {
            _uiState.update { it.copy(errorMessage = "Link compartilhado não é da Amazon Brasil nem do Mercado Livre.") }
        }
    }

    fun consumeIncomingShareUrl() {
        _uiState.update { it.copy(incomingShareUrl = null) }
    }

    fun handleOAuthCallback(code: String, localState: String?) {
        if (!sessionStore.consumeOAuthState(localState)) {
            _uiState.update { it.copy(loading = false, errorMessage = "Sessão de login inválida ou expirada. Tente entrar novamente.") }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(loading = true, errorMessage = null) }
            try {
                val exchange = api.exchangeAuthCode(code)
                sessionStore.saveAuth(exchange)
                _uiState.update {
                    it.copy(
                        loading = false,
                        authenticated = true,
                        paired = exchange.paired,
                        user = exchange.user,
                    )
                }
                if (exchange.paired) {
                    refreshAll()
                    startSse()
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(loading = false, errorMessage = e.message ?: "Falha ao concluir login Google.") }
            }
        }
    }

    fun bootstrapSession() {
        viewModelScope.launch {
            _uiState.update { it.copy(loading = true, errorMessage = null) }
            try {
                val me = api.getMe()
                sessionStore.paired = me.paired
                sessionStore.userEmail = me.user.email
                sessionStore.userName = me.user.name
                _uiState.update {
                    it.copy(
                        loading = false,
                        authenticated = true,
                        paired = me.paired,
                        user = me.user,
                    )
                }
                if (me.paired) {
                    syncFcmTokenBestEffort()
                    refreshAll()
                    startSse()
                }
            } catch (e: ApiException) {
                if (e.statusCode == 401) {
                    stopSse()
                    _uiState.update {
                        VigiaUiState(
                            vpsUrl = sessionStore.vpsUrl,
                            errorMessage = "Sessão expirada ou dispositivo desconectado pelo computador.",
                        )
                    }
                } else {
                    _uiState.update { it.copy(loading = false, errorMessage = e.message) }
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(loading = false, errorMessage = e.message ?: "Servidor VPS inacessível.") }
            }
        }
    }

    fun pairWithQrRaw(rawQr: String) {
        viewModelScope.launch {
            _uiState.update { it.copy(loading = true, errorMessage = null) }
            try {
                val parsed = api.json.decodeFromString<QrPayload>(rawQr.trim())
                val normalizedQrUrl = parsed.vpsUrl.trim().trimEnd('/')
                if (normalizedQrUrl.isNotEmpty() && normalizedQrUrl != sessionStore.vpsUrl) {
                    _uiState.update {
                        it.copy(
                            loading = false,
                            errorMessage = "Este QR Code pertence a outro servidor ($normalizedQrUrl). Ajuste o servidor na tela de login.",
                        )
                    }
                    return@launch
                }
                val fcmToken = fetchCurrentFcmToken()
                val pairRes = api.pairDevice(parsed.token, fcmToken)
                sessionStore.paired = pairRes.paired
                _uiState.update {
                    it.copy(
                        loading = false,
                        paired = pairRes.paired,
                        statusMessage = "Dispositivo pareado com sucesso!",
                    )
                }
                if (pairRes.paired) {
                    refreshAll()
                    startSse()
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(loading = false, errorMessage = e.message ?: "QR Code inválido ou expirado.") }
            }
        }
    }

    fun refreshAll() {
        viewModelScope.launch {
            if (!sessionStore.paired) return@launch
            try {
                val userData = api.getUserData()
                val runtime = api.getRuntimeState()
                _uiState.update {
                    it.copy(
                        products = userData.products,
                        settings = userData.settings ?: VigiaSettings(),
                        dataVersion = userData.version,
                        runtimeByProductId = runtime.runtime.associateBy { r -> r.productId },
                        pcs = runtime.pcs,
                        monitoring = runtime.monitoring,
                        recentEvents = runtime.recentEvents,
                        recentPurchases = runtime.recentPurchases,
                        errorMessage = null,
                    )
                }
            } catch (e: ApiException) {
                if (e.statusCode == 401) {
                    stopSse()
                    _uiState.update {
                        VigiaUiState(
                            vpsUrl = sessionStore.vpsUrl,
                            errorMessage = "Sessão revogada. Faça login novamente.",
                        )
                    }
                } else {
                    _uiState.update { it.copy(errorMessage = e.message) }
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(errorMessage = e.message ?: "Erro ao sincronizar dados.") }
            }
        }
    }

    fun toggleMonitoring() {
        viewModelScope.launch {
            val action = if (_uiState.value.monitoring.running) "stop" else "start"
            try {
                val schedule = api.controlMonitoring(action = action)
                _uiState.update {
                    it.copy(
                        monitoring = schedule,
                        statusMessage = if (schedule.running) "Monitoramento iniciado nos PCs." else "Monitoramento pausado.",
                        errorMessage = null,
                    )
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(errorMessage = e.message ?: "Falha ao controlar monitoramento.") }
            }
        }
    }

    fun updateMonitoringInterval(seconds: Int) {
        viewModelScope.launch {
            val clamped = seconds.coerceIn(15, 120)
            try {
                val schedule = api.controlMonitoring(intervalSeconds = clamped)
                _uiState.update {
                    it.copy(
                        monitoring = schedule,
                        settings = it.settings.copy(monitoring = it.settings.monitoring.copy(intervalSeconds = clamped)),
                        statusMessage = "Intervalo atualizado para $clamped s.",
                        errorMessage = null,
                    )
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(errorMessage = e.message ?: "Falha ao atualizar intervalo.") }
            }
        }
    }

    fun upsertProduct(
        existingId: String?,
        url: String,
        name: String,
        target: Double?,
        quantity: Int,
        alert: Boolean,
        auto: Boolean,
        expectedSellerId: String?,
        notificationLevel: String,
    ) {
        viewModelScope.launch {
            val store = StoreDetector.detectStoreFromUrl(url)
            if (store == null) {
                _uiState.update { it.copy(errorMessage = "Informe um link HTTPS da Amazon Brasil ou Mercado Livre Brasil.") }
                return@launch
            }
            val current = _uiState.value.products.toMutableList()
            val item = ProductItem(
                id = existingId ?: UUID.randomUUID().toString(),
                store = store,
                url = url.trim(),
                name = name.trim(),
                target = target,
                quantity = quantity.coerceIn(1, 100),
                alert = alert,
                auto = if (target == null) false else auto,
                expectedSellerId = if (store == "ml") expectedSellerId?.trim()?.takeIf { it.isNotEmpty() } else null,
                notificationLevel = notificationLevel,
            )
            val idx = current.indexOfFirst { it.id == item.id }
            if (idx >= 0) current[idx] = item else current.add(item)
            saveProductsAndSettings(current, _uiState.value.settings, "Produto salvo!")
        }
    }

    fun removeProduct(productId: String) {
        viewModelScope.launch {
            val next = _uiState.value.products.filterNot { it.id == productId }
            saveProductsAndSettings(next, _uiState.value.settings, "Produto removido.")
        }
    }

    fun saveSettings(nextSettings: VigiaSettings) {
        viewModelScope.launch {
            saveProductsAndSettings(_uiState.value.products, nextSettings, "Configurações salvas!")
        }
    }

    private suspend fun saveProductsAndSettings(
        products: List<ProductItem>,
        settings: VigiaSettings,
        successMsg: String,
    ) {
        _uiState.update { it.copy(loading = true, errorMessage = null) }
        try {
            val saved = api.saveUserData(products, settings, baseVersion = _uiState.value.dataVersion)
            _uiState.update {
                it.copy(
                    loading = false,
                    products = products,
                    settings = settings,
                    dataVersion = saved.version,
                    statusMessage = successMsg,
                )
            }
        } catch (e: ApiException) {
            if (e.statusCode == 409) {
                // Recarrega versão atual e tenta salvar novamente
                refreshAll()
                _uiState.update {
                    it.copy(
                        loading = false,
                        errorMessage = "Outro dispositivo alterou os dados. Lista atualizada — tente salvar novamente.",
                    )
                }
            } else {
                _uiState.update { it.copy(loading = false, errorMessage = e.message) }
            }
        } catch (e: Exception) {
            _uiState.update { it.copy(loading = false, errorMessage = e.message ?: "Falha ao salvar na VPS.") }
        }
    }

    fun checkForApkUpdate() {
        viewModelScope.launch {
            try {
                val manifest = api.getLatestAndroidUpdate()
                if (manifest.available && manifest.version != null && manifest.version != BuildConfig.VERSION_NAME) {
                    _uiState.update {
                        it.copy(
                            availableUpdate = manifest,
                            statusMessage = "Nova versão ${manifest.version} disponível!",
                        )
                    }
                } else {
                    _uiState.update { it.copy(availableUpdate = null, statusMessage = "Você já está na versão mais recente (${BuildConfig.VERSION_NAME}).") }
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(errorMessage = e.message ?: "Falha ao checar atualizações.") }
            }
        }
    }

    fun downloadAndInstallApk(manifest: UpdateManifest) {
        val filename = manifest.filename?.trim() ?: return
        val expectedSha256 = manifest.sha256?.trim().orEmpty()
        if (!Regex("^[a-zA-Z0-9._-]+\\.apk$").matches(filename)) {
            _uiState.update { it.copy(errorMessage = "Nome de arquivo APK inválido.") }
            return
        }
        if (!Regex("^[a-fA-F0-9]{64}$").matches(expectedSha256)) {
            _uiState.update { it.copy(errorMessage = "Atualização bloqueada: checksum SHA-256 ausente ou inválido.") }
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(loading = true, errorMessage = null) }
            try {
                val updatesDir = File(getApplication<Application>().cacheDir, "updates").apply { mkdirs() }
                val target = File(updatesDir, filename)
                if (!target.canonicalPath.startsWith(updatesDir.canonicalPath + File.separator)) {
                    throw SecurityException("Caminho de destino inválido para o APK.")
                }
                api.downloadApk(filename, target)
                val actual = ApkUpdater.sha256Hex(target)
                if (!actual.equals(expectedSha256, ignoreCase = true)) {
                    target.delete()
                    throw IllegalStateException("Integridade do APK falhou (SHA-256 divergente).")
                }
                _uiState.update { it.copy(loading = false, statusMessage = "Abrindo instalador do APK…") }
                ApkUpdater.launchInstaller(getApplication(), target)
            } catch (e: Exception) {
                _uiState.update { it.copy(loading = false, errorMessage = e.message ?: "Falha ao baixar APK.") }
            }
        }
    }

    fun logout() {
        viewModelScope.launch {
            stopSse()
            api.logout()
            _uiState.value = VigiaUiState(vpsUrl = sessionStore.vpsUrl)
        }
    }

    private fun startSse() {
        stopSse()
        sseCall = api.openSseStream(
            onEvent = { eventName, _ ->
                if (eventName in setOf("config_updated", "monitoring_schedule", "runtime_updated", "pcs_updated", "purchase_updated", "notification_event")) {
                    refreshAll()
                }
            },
            onClosed = {
                sseReconnectJob?.cancel()
                sseReconnectJob = viewModelScope.launch {
                    delay(4_000)
                    if (sessionStore.sessionToken != null && sessionStore.paired) {
                        startSse()
                    }
                }
            },
        )
    }

    private fun stopSse() {
        sseReconnectJob?.cancel()
        sseReconnectJob = null
        sseCall?.cancel()
        sseCall = null
    }

    private fun syncFcmTokenBestEffort() {
        val cached = sessionStore.fcmToken
        if (!cached.isNullOrBlank()) {
            viewModelScope.launch { runCatching { api.updateFcmToken(cached) } }
        }
        runCatching {
            FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
                if (!token.isNullOrBlank()) {
                    sessionStore.fcmToken = token
                    viewModelScope.launch { runCatching { api.updateFcmToken(token) } }
                }
            }
        }
    }

    private fun fetchCurrentFcmToken(): String? {
        return sessionStore.fcmToken
    }

    override fun onCleared() {
        stopSse()
        super.onCleared()
    }
}
