package com.vigia.app.ui

import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import androidx.compose.runtime.Immutable
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.google.firebase.messaging.FirebaseMessaging
import com.vigia.app.BuildConfig
import com.vigia.app.data.ApiException
import com.vigia.app.data.ApkUpdater
import com.vigia.app.data.AvailabilityHistoryEntry
import com.vigia.app.data.MonitoringSchedule
import com.vigia.app.data.NotificationEventItem
import com.vigia.app.data.NotificationTestUtils
import com.vigia.app.data.PcDevice
import com.vigia.app.data.ProductItem
import com.vigia.app.data.PurchaseClaimItem
import com.vigia.app.data.PurchaseOrderEntry
import com.vigia.app.data.QrPayload
import com.vigia.app.data.RuntimeProductState
import com.vigia.app.data.SemverUtils
import com.vigia.app.data.SessionStore
import com.vigia.app.data.SsePcsUpdatedEvent
import com.vigia.app.data.SseRuntimeUpdatedEvent
import com.vigia.app.data.StoreDetector
import com.vigia.app.data.UpdateManifest
import com.vigia.app.data.UpdatePolicyUtils
import com.vigia.app.data.UserProfile
import com.vigia.app.data.VigiaApiClient
import com.vigia.app.data.VigiaSettings
import com.vigia.app.notifications.AlarmDispatcher
import com.vigia.app.notifications.AlarmPayload
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Call
import java.io.File
import java.io.IOException
import java.util.UUID

@Immutable
data class ApkDownloadProgress(
    val active: Boolean = false,
    val phase: String = "",
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = -1L,
) {
    val fraction: Float?
        get() = if (totalBytes > 0L) (downloadedBytes.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f) else null
}

@Immutable
data class PendingNotificationTest(
    val level: String,
    val label: String,
    val remainingSeconds: Int,
    val mode: String, // "fcm" | "local"
)

@Immutable
data class VigiaUiState(
    val initializing: Boolean = true,
    val loading: Boolean = false,
    val refreshing: Boolean = false,
    val isOffline: Boolean = false,
    val offlineReason: String? = null,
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
    val purchaseOrders: List<PurchaseOrderEntry> = emptyList(),
    val availabilityHistory: List<AvailabilityHistoryEntry> = emptyList(),
    val incomingShareUrl: String? = null,
    val availableUpdate: UpdateManifest? = null,
    val forceUpdateRequired: Boolean = false,
    val apkDownload: ApkDownloadProgress = ApkDownloadProgress(),
    val pendingNotificationTest: PendingNotificationTest? = null,
    val statusMessage: String? = null,
    val errorMessage: String? = null,
)

class VigiaViewModel(application: Application) : AndroidViewModel(application) {
    private val sessionStore = SessionStore.getInstance(application)
    val api = VigiaApiClient(application, sessionStore)

    private val _uiState = MutableStateFlow(VigiaUiState())
    val uiState: StateFlow<VigiaUiState> = _uiState.asStateFlow()

    private var sseCall: Call? = null
    private var sseReconnectJob: Job? = null
    private var debouncedRefreshJob: Job? = null
    private var testCountdownJob: Job? = null
    @Volatile
    private var appInForeground: Boolean = true
    private var sseConnectedOnce: Boolean = false
    private var lastAutoUpdateCheckMs: Long = 0L
    private val connectivityManager =
        application.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
    private var networkCallbackRegistered: Boolean = false

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            handleNetworkChanged()
        }

        override fun onLost(network: Network) {
            handleNetworkChanged()
        }

        override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
            handleNetworkChanged()
        }

        override fun onUnavailable() {
            handleNetworkChanged()
        }
    }

    private fun hasActiveNetwork(): Boolean {
        val cm = connectivityManager ?: return true
        val active = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(active) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    private fun isNetworkFailure(e: Throwable): Boolean {
        var cur: Throwable? = e
        while (cur != null) {
            if (cur is IOException) return true
            cur = cur.cause
        }
        return false
    }

    private fun computeOfflineReason(): String =
        if (!hasActiveNetwork()) "Celular sem acesso à internet" else "Sem conexão com o servidor"

    private fun markOffline(reason: String = computeOfflineReason()) {
        _uiState.update { it.copy(isOffline = true, offlineReason = reason) }
    }

    private fun markOnline() {
        _uiState.update {
            if (it.isOffline || it.offlineReason != null) it.copy(isOffline = false, offlineReason = null) else it
        }
    }

    private fun handleNetworkChanged() {
        val online = hasActiveNetwork()
        if (!online) {
            markOffline("Celular sem acesso à internet")
            return
        }
        val wasOffline = _uiState.value.isOffline
        if (wasOffline && appInForeground && sessionStore.sessionToken != null && sessionStore.paired) {
            refreshAll(manual = false)
            if (sseCall == null) startSse()
        }
    }

    init {
        runCatching {
            connectivityManager?.registerDefaultNetworkCallback(networkCallback)
            networkCallbackRegistered = connectivityManager != null
        }
        if (!hasActiveNetwork()) {
            _uiState.update { it.copy(isOffline = true, offlineReason = "Celular sem acesso à internet") }
        }
        // Carrega o EncryptedSharedPreferences fora da Main Thread para abertura instantânea
        viewModelScope.launch(Dispatchers.IO) {
            sessionStore.ensureLoaded()
            val hasToken = sessionStore.sessionToken != null
            _uiState.update {
                it.copy(
                    initializing = false,
                    vpsUrl = sessionStore.vpsUrl,
                    authenticated = hasToken,
                    paired = sessionStore.paired,
                    user = sessionStore.userEmail?.let { email ->
                        UserProfile(email = email, name = sessionStore.userName.orEmpty())
                    },
                )
            }
            if (hasToken) {
                bootstrapSession()
            }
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

    fun notifyMessage(msg: String, isError: Boolean = false) {
        if (isError) _uiState.update { it.copy(errorMessage = msg) }
        else _uiState.update { it.copy(statusMessage = msg) }
    }

    fun scheduleTestNotification(level: String, delaySeconds: Int) {
        val clampedDelay = NotificationTestUtils.clampDelaySeconds(delaySeconds)
        val label = NotificationTestUtils.levelLabel(level)
        val appContext = getApplication<Application>()

        fun dispatchLocalNow(): Boolean {
            return AlarmDispatcher.dispatch(
                appContext,
                AlarmPayload(
                    level = level,
                    eventType = "TESTE",
                    title = "Vigia · Teste ($label)",
                    body = NotificationTestUtils.levelDescription(level),
                    productName = "Produto de Exemplo",
                ),
            )
        }

        testCountdownJob?.cancel()
        testCountdownJob = null

        if (clampedDelay == 0) {
            _uiState.update { it.copy(pendingNotificationTest = null) }
            val dispatched = dispatchLocalNow()
            if (dispatched) {
                if (level != "extreme") notifyMessage("Notificação de teste ($label) enviada!", false)
            } else {
                notifyMessage("Permita as notificações do Android primeiro.", true)
            }
            return
        }

        viewModelScope.launch {
            _uiState.update { it.copy(errorMessage = null) }
            // Garante que o token FCM esteja registrado na VPS antes de agendar
            sessionStore.fcmToken?.takeIf { it.isNotBlank() }?.let { token ->
                runCatching { api.updateFcmToken(token) }
            }
            val serverRes = runCatching { api.scheduleTestNotification(level, clampedDelay) }.getOrNull()
            val useServerFcm = serverRes?.ok == true && serverRes.scheduled && serverRes.mode == "fcm"

            if (!useServerFcm && level == "extreme") {
                val reason = serverRes?.reason ?: "Sem conexão com o servidor VPS para push FCM."
                notifyMessage("Alarme Extremo fora do app requer FCM ativo ($reason). Use 'Agora' para testar localmente.", true)
                return@launch
            }

            val mode = if (useServerFcm) "fcm" else "local"
            testCountdownJob = viewModelScope.launch {
                for (sec in clampedDelay downTo 1) {
                    _uiState.update {
                        it.copy(
                            pendingNotificationTest = PendingNotificationTest(
                                level = level,
                                label = label,
                                remainingSeconds = sec,
                                mode = mode,
                            ),
                        )
                    }
                    delay(1_000L)
                }
                _uiState.update { it.copy(pendingNotificationTest = null) }
                if (!useServerFcm) {
                    val dispatched = dispatchLocalNow()
                    if (!dispatched) {
                        notifyMessage("Permita as notificações do Android primeiro.", true)
                    }
                }
            }
        }
    }

    fun cancelTestNotification() {
        testCountdownJob?.cancel()
        testCountdownJob = null
        val wasFcm = _uiState.value.pendingNotificationTest?.mode == "fcm"
        _uiState.update { it.copy(pendingNotificationTest = null, statusMessage = "Teste de notificação cancelado.") }
        if (wasFcm) {
            viewModelScope.launch { api.cancelScheduledTestNotification() }
        }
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
        viewModelScope.launch {
            sessionStore.ensureLoaded()
            val pkceVerifier = sessionStore.consumeOAuthState(localState)
            if (pkceVerifier == null) {
                _uiState.update { it.copy(loading = false, errorMessage = "Sessão de login inválida ou expirada. Tente entrar novamente.") }
                return@launch
            }
            _uiState.update { it.copy(loading = true, errorMessage = null) }
            try {
                val exchange = api.exchangeAuthCode(code, pkceVerifier)
                sessionStore.saveAuth(exchange)
                _uiState.update {
                    it.copy(
                        initializing = false,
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
                        initializing = false,
                        loading = false,
                        isOffline = false,
                        offlineReason = null,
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
                maybeCheckForApkUpdateAuto(force = true)
            } catch (e: ApiException) {
                if (e.statusCode == 401) {
                    stopSse()
                    _uiState.update {
                        VigiaUiState(
                            initializing = false,
                            vpsUrl = sessionStore.vpsUrl,
                            errorMessage = "Sessão expirada ou dispositivo desconectado pelo computador.",
                        )
                    }
                } else {
                    _uiState.update { it.copy(initializing = false, loading = false, isOffline = false, offlineReason = null, errorMessage = e.message) }
                }
            } catch (e: Exception) {
                val offline = isNetworkFailure(e) || !hasActiveNetwork()
                val reason = if (offline) computeOfflineReason() else null
                _uiState.update {
                    it.copy(
                        initializing = false,
                        loading = false,
                        isOffline = offline,
                        offlineReason = reason,
                        errorMessage = if (offline) reason else (e.message ?: "Servidor VPS inacessível."),
                    )
                }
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
                val fcmToken = sessionStore.fcmToken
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
                    syncFcmTokenBestEffort()
                    refreshAll()
                    startSse()
                }
            } catch (e: Exception) {
                _uiState.update { it.copy(loading = false, errorMessage = e.message ?: "QR Code inválido ou expirado.") }
            }
        }
    }

    fun refreshAll(manual: Boolean = false) {
        viewModelScope.launch {
            if (!sessionStore.paired) return@launch
            if (manual && _uiState.value.refreshing) return@launch
            val startedAt = SystemClock.elapsedRealtime()
            if (manual) {
                _uiState.update { it.copy(refreshing = true, errorMessage = null) }
            }
            try {
                if (!hasActiveNetwork()) {
                    val reason = "Celular sem acesso à internet"
                    _uiState.update {
                        it.copy(
                            isOffline = true,
                            offlineReason = reason,
                            errorMessage = if (manual) reason else it.errorMessage,
                        )
                    }
                    return@launch
                }
                // Busca dados e runtime em paralelo
                val userDataDeferred = async { api.getUserData() }
                val runtimeDeferred = async { api.getRuntimeState() }
                val historyDeferred = async { runCatching { api.getAvailabilityHistory() }.getOrNull() }
                val userData = userDataDeferred.await()
                val runtime = runtimeDeferred.await()
                val history = historyDeferred.await()
                val baseSettings = userData.settings ?: VigiaSettings()
                val syncedSettings = baseSettings.copy(
                    monitoring = baseSettings.monitoring.copy(intervalSeconds = runtime.monitoring.intervalSeconds),
                )
                _uiState.update {
                    it.copy(
                        isOffline = false,
                        offlineReason = null,
                        products = userData.products,
                        settings = syncedSettings,
                        dataVersion = userData.version,
                        runtimeByProductId = runtime.runtime.associateBy { r -> r.productId },
                        pcs = runtime.pcs,
                        monitoring = runtime.monitoring,
                        recentEvents = runtime.recentEvents,
                        recentPurchases = runtime.recentPurchases,
                        purchaseOrders = runtime.purchaseOrders,
                        availabilityHistory = history?.entries ?: it.availabilityHistory,
                        errorMessage = null,
                    )
                }
            } catch (e: ApiException) {
                if (e.statusCode == 401) {
                    stopSse()
                    _uiState.update {
                        VigiaUiState(
                            initializing = false,
                            vpsUrl = sessionStore.vpsUrl,
                            errorMessage = "Sessão revogada. Faça login novamente.",
                        )
                    }
                } else {
                    _uiState.update { it.copy(isOffline = false, offlineReason = null, errorMessage = e.message) }
                }
            } catch (e: Exception) {
                val offline = isNetworkFailure(e) || !hasActiveNetwork()
                val reason = if (offline) computeOfflineReason() else null
                _uiState.update {
                    it.copy(
                        isOffline = offline,
                        offlineReason = reason,
                        errorMessage = if (offline) reason else (e.message ?: "Erro ao sincronizar dados."),
                    )
                }
            } finally {
                if (manual) {
                    val elapsed = SystemClock.elapsedRealtime() - startedAt
                    if (elapsed < 450L) delay(450L - elapsed)
                    _uiState.update { it.copy(refreshing = false) }
                }
            }
        }
    }

    private fun refreshConfigOnlyDebounced() {
        debouncedRefreshJob?.cancel()
        debouncedRefreshJob = viewModelScope.launch {
            delay(300)
            if (!sessionStore.paired) return@launch
            runCatching {
                val userData = api.getUserData()
                _uiState.update {
                    it.copy(
                        products = userData.products,
                        settings = userData.settings ?: VigiaSettings(),
                        dataVersion = userData.version,
                    )
                }
            }
        }
    }

    fun toggleMonitoring() {
        viewModelScope.launch {
            val current = _uiState.value
            val action = if (current.monitoring.running) "stop" else "start"
            val onlinePcs = maxOf(current.monitoring.activePcCount, current.pcs.count { it.online })
            if (action == "start" && onlinePcs <= 0) {
                _uiState.update {
                    it.copy(errorMessage = "Nenhum computador online. Abra o Vigia no PC para iniciar o monitoramento.")
                }
                return@launch
            }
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
                val offline = isNetworkFailure(e) || !hasActiveNetwork()
                val reason = if (offline) computeOfflineReason() else null
                _uiState.update {
                    it.copy(
                        isOffline = offline,
                        offlineReason = reason ?: it.offlineReason,
                        errorMessage = if (offline) reason else (e.message ?: "Falha ao controlar monitoramento."),
                    )
                }
            }
        }
    }

    fun updateMonitoringInterval(seconds: Int) {
        viewModelScope.launch {
            val isAdmin = _uiState.value.user?.role == "admin"
            val clamped = if (isAdmin) seconds.coerceIn(1, 86400) else seconds.coerceIn(15, 120)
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
        priority: Boolean = false,
    ) {
        viewModelScope.launch {
            val store = StoreDetector.detectStoreFromUrl(url)
            if (store == null) {
                _uiState.update { it.copy(errorMessage = "Informe um link HTTPS da Amazon Brasil ou Mercado Livre Brasil.") }
                return@launch
            }
            val current = _uiState.value.products.toMutableList()
            val prev = existingId?.let { id -> current.firstOrNull { it.id == id } }
            val otherStoreProducts = current.filter { it.store == store && it.id != existingId }
            if (otherStoreProducts.size >= 10) {
                val label = if (store == "amazon") "Amazon" else "Mercado Livre"
                _uiState.update { it.copy(errorMessage = "O limite desta plataforma ($label) é de 10 produtos.") }
                return@launch
            }
            val newCode = StoreDetector.extractProductCode(store, url)
            if (newCode != null && otherStoreProducts.any { StoreDetector.extractProductCode(it.store, it.url) == newCode }) {
                _uiState.update { it.copy(errorMessage = "Este anúncio ($newCode) já está cadastrado.") }
                return@launch
            }
            val effectivePriority = store == "amazon" && target != null && priority
            if (effectivePriority && otherStoreProducts.count { it.priority } >= 2) {
                _uiState.update { it.copy(errorMessage = "O limite do modo Prioridade é de até 2 produtos da Amazon.") }
                return@launch
            }
            val effectiveAuto = if (target == null) false else (auto || effectivePriority)
            val item = ProductItem(
                id = existingId ?: UUID.randomUUID().toString(),
                store = store,
                url = url.trim(),
                name = name.trim(),
                title = prev?.title,
                imageUrl = prev?.imageUrl,
                target = target,
                quantity = quantity.coerceIn(1, 100),
                alert = alert,
                auto = effectiveAuto,
                priority = effectiveAuto && effectivePriority,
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

    private fun maybeCheckForApkUpdateAuto(force: Boolean = false) {
        if (!hasActiveNetwork()) return
        val now = SystemClock.elapsedRealtime()
        if (!force && now - lastAutoUpdateCheckMs < 15 * 60_000L) return
        lastAutoUpdateCheckMs = now
        checkForApkUpdate(silent = true)
    }

    fun checkForApkUpdate(silent: Boolean = false) {
        viewModelScope.launch {
            try {
                val manifest = api.getLatestAndroidUpdate()
                val eval = UpdatePolicyUtils.evaluate(BuildConfig.VERSION_NAME, manifest)
                if (eval.hasUpdate) {
                    _uiState.update {
                        it.copy(
                            availableUpdate = manifest,
                            forceUpdateRequired = eval.forceRequired,
                            statusMessage = if (!silent && !eval.forceRequired) "Nova versão ${manifest.version} disponível!" else it.statusMessage,
                        )
                    }
                } else {
                    _uiState.update {
                        it.copy(
                            availableUpdate = null,
                            forceUpdateRequired = false,
                            statusMessage = if (!silent) "Você já está na versão mais recente (${BuildConfig.VERSION_NAME})." else it.statusMessage,
                        )
                    }
                }
            } catch (e: Exception) {
                if (!silent) {
                    _uiState.update { it.copy(errorMessage = e.message ?: "Falha ao checar atualizações.") }
                }
            }
        }
    }

    fun downloadAndInstallApk(manifest: UpdateManifest) {
        if (_uiState.value.apkDownload.active) return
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
            val versionLabel = manifest.version?.let { "v$it" } ?: "nova versão"
            _uiState.update {
                it.copy(
                    loading = true,
                    errorMessage = null,
                    apkDownload = ApkDownloadProgress(active = true, phase = "Conectando para baixar $versionLabel…"),
                )
            }
            try {
                val updatesDir = File(getApplication<Application>().cacheDir, "updates").apply { mkdirs() }
                val target = File(updatesDir, filename)
                if (!target.canonicalPath.startsWith(updatesDir.canonicalPath + File.separator)) {
                    throw SecurityException("Caminho de destino inválido para o APK.")
                }
                api.downloadApk(filename, target) { downloaded, total ->
                    _uiState.update {
                        it.copy(
                            apkDownload = ApkDownloadProgress(
                                active = true,
                                phase = "Baixando $versionLabel…",
                                downloadedBytes = downloaded,
                                totalBytes = total,
                            ),
                        )
                    }
                }
                _uiState.update {
                    it.copy(
                        apkDownload = it.apkDownload.copy(
                            phase = "Verificando integridade (SHA-256)…",
                            totalBytes = -1L,
                        ),
                    )
                }
                val actual = withContext(Dispatchers.IO) { ApkUpdater.sha256Hex(target) }
                if (!actual.equals(expectedSha256, ignoreCase = true)) {
                    val fileSize = target.length()
                    target.delete()
                    throw IllegalStateException(
                        "Integridade do APK falhou (${fileSize} B · obtido ${actual.take(8)}… vs esperado ${expectedSha256.take(8)}…).",
                    )
                }
                _uiState.update {
                    it.copy(
                        loading = false,
                        apkDownload = ApkDownloadProgress(),
                        statusMessage = "Download concluído! Abrindo instalador…",
                    )
                }
                ApkUpdater.launchInstaller(getApplication(), target)
            } catch (e: Exception) {
                _uiState.update {
                    it.copy(
                        loading = false,
                        apkDownload = ApkDownloadProgress(),
                        errorMessage = e.message ?: "Falha ao baixar APK.",
                    )
                }
            }
        }
    }

    fun logout() {
        viewModelScope.launch {
            stopSse()
            api.logout()
            _uiState.value = VigiaUiState(initializing = false, vpsUrl = sessionStore.vpsUrl)
        }
    }

    fun onAppForeground() {
        appInForeground = true
        if (sessionStore.sessionToken != null) {
            if (sessionStore.paired) {
                refreshAll()
                if (sseCall == null) startSse()
            }
            maybeCheckForApkUpdateAuto()
        }
    }

    fun onAppBackground() {
        appInForeground = false
        stopSse()
    }

    private fun startSse() {
        stopSse()
        if (!appInForeground) return
        sseCall = api.openSseStream(
            onEvent = { eventName, rawData ->
                markOnline()
                // Aplica eventos frequentes direto em memória (zero round-trip HTTP extra!)
                when (eventName) {
                    "connected" -> {
                        if (sseConnectedOnce) {
                            refreshAll()
                        }
                        sseConnectedOnce = true
                    }
                    "runtime_updated" -> {
                        runCatching {
                            val ev = api.json.decodeFromString<SseRuntimeUpdatedEvent>(rawData)
                            if (ev.deltas.isNotEmpty()) {
                                _uiState.update { state ->
                                    val nextMap = state.runtimeByProductId.toMutableMap()
                                    for (delta in ev.deltas) {
                                        nextMap[delta.productId] = delta
                                    }
                                    state.copy(runtimeByProductId = nextMap)
                                }
                            }
                        }
                    }
                    "monitoring_schedule" -> {
                        runCatching {
                            val schedule = api.json.decodeFromString<MonitoringSchedule>(rawData)
                            _uiState.update { it.copy(monitoring = schedule) }
                        }
                    }
                    "pcs_updated" -> {
                        runCatching {
                            val ev = api.json.decodeFromString<SsePcsUpdatedEvent>(rawData)
                            val onlineCount = ev.pcs.count { it.online }
                            _uiState.update {
                                it.copy(
                                    pcs = ev.pcs,
                                    monitoring = it.monitoring.copy(activePcCount = onlineCount),
                                )
                            }
                        }
                    }
                    "config_updated" -> {
                        refreshConfigOnlyDebounced()
                    }
                    "purchase_updated", "notification_event", "history_updated" -> {
                        refreshAll()
                    }
                }
            },
            onClosed = {
                sseReconnectJob?.cancel()
                if (!hasActiveNetwork()) {
                    markOffline("Celular sem acesso à internet")
                }
                if (!appInForeground) return@openSseStream
                sseReconnectJob = viewModelScope.launch {
                    delay(4_000)
                    if (appInForeground && sessionStore.sessionToken != null && sessionStore.paired) {
                        startSse()
                    }
                }
            },
            onAuthError = { statusCode ->
                stopSse()
                if (statusCode == 401) {
                    _uiState.update {
                        VigiaUiState(
                            initializing = false,
                            vpsUrl = sessionStore.vpsUrl,
                            errorMessage = "Sessão revogada ou dispositivo desconectado pelo computador.",
                        )
                    }
                } else if (statusCode == 403) {
                    _uiState.update {
                        it.copy(
                            paired = false,
                            errorMessage = "Pareamento necessário. Leia o QR Code gerado no computador.",
                        )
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

    @Suppress("DEPRECATION")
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

    override fun onCleared() {
        stopSse()
        if (networkCallbackRegistered) {
            runCatching { connectivityManager?.unregisterNetworkCallback(networkCallback) }
            networkCallbackRegistered = false
        }
        super.onCleared()
    }
}
