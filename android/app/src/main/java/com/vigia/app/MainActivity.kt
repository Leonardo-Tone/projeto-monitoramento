package com.vigia.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.NotificationsOff
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.vigia.app.data.UpdateManifest
import com.vigia.app.notifications.AlarmDispatcher
import com.vigia.app.notifications.ExtremeAlarmService
import com.vigia.app.ui.ApkDownloadProgress
import com.vigia.app.ui.HistoryHubScreen
import com.vigia.app.ui.LoginScreen
import com.vigia.app.ui.ProductsScreen
import com.vigia.app.ui.QrPairingScreen
import com.vigia.app.ui.SettingsScreen
import com.vigia.app.ui.VigiaViewModel
import com.vigia.app.ui.theme.VigiaCard
import com.vigia.app.ui.theme.VigiaTheme
import com.vigia.app.ui.theme.VigiaThemeColors
import kotlin.math.roundToInt

class MainActivity : ComponentActivity() {
    private val viewModel: VigiaViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestHighRefreshRate()
        handleIncomingIntent(intent)

        setContent {
            VigiaTheme {
                VigiaRoot(viewModel)
            }
        }
    }

    private fun requestHighRefreshRate() {
        runCatching {
            val display = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R) {
                this.display
            } else {
                @Suppress("DEPRECATION")
                windowManager.defaultDisplay
            } ?: return
            val current = display.mode
            val best = display.supportedModes
                .filter { it.physicalWidth == current.physicalWidth && it.physicalHeight == current.physicalHeight }
                .maxByOrNull { it.refreshRate }
            if (best != null && best.modeId != current.modeId) {
                window.attributes = window.attributes.apply {
                    preferredDisplayModeId = best.modeId
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        viewModel.onAppForeground()
    }

    override fun onStop() {
        super.onStop()
        viewModel.onAppBackground()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent)
    }

    private fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_VIEW -> {
                val uri = intent.data
                if (uri?.scheme == "vigia" && uri.host == "auth" && uri.path == "/callback") {
                    val code = uri.getQueryParameter("code")
                    val localState = uri.getQueryParameter("local_state")
                    if (!code.isNullOrBlank()) {
                        viewModel.handleOAuthCallback(code, localState)
                    }
                }
            }
            Intent.ACTION_SEND -> {
                if (intent.type == "text/plain") {
                    viewModel.setIncomingShareText(intent.getStringExtra(Intent.EXTRA_TEXT))
                }
            }
        }
    }
}

private enum class RootScreen { INIT, LOGIN, PAIRING, MAIN }

@Composable
private fun VigiaRoot(viewModel: VigiaViewModel) {
    val context = LocalContext.current
    val state by viewModel.uiState.collectAsState()
    val alarmRunning by ExtremeAlarmService.isRunning.collectAsState()
    val colors = VigiaThemeColors.current
    val snackbarHostState = remember { SnackbarHostState() }
    var selectedTab by remember { mutableIntStateOf(0) }
    var historySubTab by remember { mutableIntStateOf(0) }

    LaunchedEffect(state.statusMessage, state.errorMessage) {
        val msg = state.errorMessage ?: state.statusMessage
        if (!msg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearMessages()
        }
    }

    val rootScreen = when {
        state.initializing -> RootScreen.INIT
        !state.authenticated -> RootScreen.LOGIN
        !state.paired -> RootScreen.PAIRING
        else -> RootScreen.MAIN
    }

    Column(modifier = Modifier.fillMaxSize().background(colors.surface)) {
        // Barra global de emergência sempre visível enquanto o Alarme Extremo estiver tocando
        AnimatedVisibility(
            visible = alarmRunning,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.error)
                    .statusBarsPadding()
                    .clickable { AlarmDispatcher.stopExtremeAlarm(context) }
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
            ) {
                Icon(Icons.Default.NotificationsOff, contentDescription = null, tint = Color.White)
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "Alarme tocando — toque aqui para silenciar",
                    color = Color.White,
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        // Banner persistente de atualização recomendada (soft update)
        val softUpdate = state.availableUpdate.takeIf { !state.forceUpdateRequired && rootScreen == RootScreen.MAIN }
        AnimatedVisibility(
            visible = softUpdate != null,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            softUpdate?.let { manifest ->
                SoftUpdateBanner(
                    manifest = manifest,
                    apkDownload = state.apkDownload,
                    applyStatusBarPadding = !alarmRunning,
                    onUpdateClick = { viewModel.downloadAndInstallApk(manifest) },
                )
            }
        }

        if (state.forceUpdateRequired && state.availableUpdate != null) {
            ForceUpdateScreen(
                manifest = state.availableUpdate!!,
                apkDownload = state.apkDownload,
                errorMessage = state.errorMessage,
                onUpdateClick = { viewModel.downloadAndInstallApk(state.availableUpdate!!) },
                modifier = Modifier.weight(1f),
            )
            return@Column
        }

        AnimatedContent(
            targetState = rootScreen,
            transitionSpec = {
                fadeIn(tween(180)) togetherWith fadeOut(tween(130))
            },
            label = "root_transition",
            modifier = Modifier.weight(1f),
        ) { screen ->
            when (screen) {
                RootScreen.INIT -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = colors.accentFill)
                    }
                }
                RootScreen.LOGIN -> {
                    Surface(color = colors.surface) {
                        LoginScreen(
                            vpsUrl = state.vpsUrl,
                            loading = state.loading,
                            errorMessage = state.errorMessage,
                            onUpdateVpsUrl = viewModel::updateVpsUrl,
                            onLoginClick = { viewModel.api.buildGoogleLoginUrl() },
                        )
                    }
                }
                RootScreen.PAIRING -> {
                    Surface(color = colors.surface) {
                        QrPairingScreen(
                            userEmail = state.user?.email.orEmpty(),
                            loading = state.loading,
                            errorMessage = state.errorMessage,
                            onQrScanned = viewModel::pairWithQrRaw,
                            onLogout = viewModel::logout,
                        )
                    }
                }
                RootScreen.MAIN -> {
                    val navItemColors = NavigationBarItemDefaults.colors(
                        selectedIconColor = colors.accent,
                        selectedTextColor = colors.accent,
                        indicatorColor = colors.accentWash,
                        unselectedIconColor = colors.muted,
                        unselectedTextColor = colors.muted,
                    )

                    Scaffold(
                        containerColor = colors.surface,
                        snackbarHost = {
                            SnackbarHost(snackbarHostState) { data ->
                                Snackbar(
                                    snackbarData = data,
                                    containerColor = colors.ink,
                                    contentColor = colors.paper,
                                )
                            }
                        },
                        bottomBar = {
                            Column {
                                HorizontalDivider(thickness = 1.dp, color = colors.line)
                                NavigationBar(
                                    containerColor = colors.navBar,
                                    tonalElevation = 0.dp,
                                ) {
                                    NavigationBarItem(
                                        selected = selectedTab == 0,
                                        onClick = { selectedTab = 0 },
                                        icon = { Icon(Icons.Default.Inventory2, contentDescription = "Produtos") },
                                        label = { Text("Produtos") },
                                        colors = navItemColors,
                                    )
                                    NavigationBarItem(
                                        selected = selectedTab == 1,
                                        onClick = { selectedTab = 1 },
                                        icon = { Icon(Icons.Default.History, contentDescription = "Histórico") },
                                        label = { Text("Histórico") },
                                        colors = navItemColors,
                                    )
                                    NavigationBarItem(
                                        selected = selectedTab == 2,
                                        onClick = { selectedTab = 2 },
                                        icon = { Icon(Icons.Default.Settings, contentDescription = "Ajustes") },
                                        label = { Text("Ajustes") },
                                        colors = navItemColors,
                                    )
                                }
                            }
                        },
                    ) { innerPadding ->
                        AnimatedContent(
                            targetState = selectedTab,
                            transitionSpec = {
                                fadeIn(tween(160)) togetherWith fadeOut(tween(110))
                            },
                            label = "tab_transition",
                            modifier = Modifier.padding(innerPadding),
                        ) { tab ->
                            when (tab) {
                                0 -> ProductsScreen(
                                    state = state,
                                    onToggleMonitoring = viewModel::toggleMonitoring,
                                    onRefresh = { viewModel.refreshAll(manual = true) },
                                    onOpenGlobalHistory = {
                                        historySubTab = 0
                                        selectedTab = 1
                                    },
                                    onSaveProduct = viewModel::upsertProduct,
                                    onRemoveProduct = viewModel::removeProduct,
                                    onConsumeShareUrl = viewModel::consumeIncomingShareUrl,
                                )
                                1 -> HistoryHubScreen(
                                    state = state,
                                    selectedSubTab = historySubTab,
                                    onSelectSubTab = { historySubTab = it },
                                    onRefresh = { viewModel.refreshAll(manual = true) },
                                )
                                else -> SettingsScreen(
                                    state = state,
                                    onUpdateInterval = viewModel::updateMonitoringInterval,
                                    onSaveSettings = viewModel::saveSettings,
                                    onRefresh = { viewModel.refreshAll(manual = true) },
                                    onCheckApkUpdate = { viewModel.checkForApkUpdate(silent = false) },
                                    onInstallApk = viewModel::downloadAndInstallApk,
                                    onScheduleTestNotification = viewModel::scheduleTestNotification,
                                    onCancelTestNotification = viewModel::cancelTestNotification,
                                    onNotifyMessage = viewModel::notifyMessage,
                                    onLogout = viewModel::logout,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SoftUpdateBanner(
    manifest: UpdateManifest,
    apkDownload: ApkDownloadProgress,
    applyStatusBarPadding: Boolean,
    onUpdateClick: () -> Unit,
) {
    val colors = VigiaThemeColors.current
    val versionLabel = manifest.version?.let { "v$it" } ?: "nova versão"
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.accentWash)
            .let { if (applyStatusBarPadding) it.statusBarsPadding() else it }
            .padding(horizontal = 14.dp, vertical = 8.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.weight(1f),
            ) {
                Icon(
                    imageVector = Icons.Default.SystemUpdate,
                    contentDescription = null,
                    tint = colors.accent,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = if (apkDownload.active) {
                        apkDownload.phase.ifBlank { "Baixando $versionLabel…" }
                    } else {
                        "App desatualizado · $versionLabel disponível"
                    },
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.ink,
                )
            }
            if (!apkDownload.active) {
                TextButton(onClick = onUpdateClick) {
                    Text("Atualizar", fontWeight = FontWeight.Bold, color = colors.accent)
                }
            } else {
                apkDownload.fraction?.let { f ->
                    Text(
                        text = "${(f * 100f).roundToInt()}%",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Bold,
                        color = colors.accent,
                    )
                }
            }
        }
        if (apkDownload.active) {
            Spacer(Modifier.height(4.dp))
            val fraction = apkDownload.fraction
            if (fraction != null) {
                LinearProgressIndicator(
                    progress = { fraction },
                    modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(4.dp)),
                    color = colors.accentFill,
                    trackColor = colors.line,
                )
            } else {
                LinearProgressIndicator(
                    modifier = Modifier.fillMaxWidth().height(4.dp).clip(RoundedCornerShape(4.dp)),
                    color = colors.accentFill,
                    trackColor = colors.line,
                )
            }
        }
    }
    HorizontalDivider(thickness = 1.dp, color = colors.line)
}

@Composable
private fun ForceUpdateScreen(
    manifest: UpdateManifest,
    apkDownload: ApkDownloadProgress,
    errorMessage: String?,
    onUpdateClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = VigiaThemeColors.current
    val versionLabel = manifest.version?.let { "v$it" } ?: "mais recente"
    Box(
        modifier = modifier
            .fillMaxSize()
            .background(colors.surface)
            .statusBarsPadding()
            .padding(24.dp),
        contentAlignment = Alignment.Center,
    ) {
        VigiaCard(modifier = Modifier.fillMaxWidth()) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Icon(
                    imageVector = Icons.Default.SystemUpdate,
                    contentDescription = null,
                    tint = colors.warning,
                    modifier = Modifier.size(44.dp),
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = "Atualização obrigatória",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    color = colors.ink,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(8.dp))
                Text(
                    text = "Sua versão (v${BuildConfig.VERSION_NAME}) não é mais compatível. Atualize para a $versionLabel para continuar usando o Vigia.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.secondary,
                    textAlign = TextAlign.Center,
                )
                if (!manifest.notes.isNullOrBlank()) {
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = manifest.notes,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.muted,
                        textAlign = TextAlign.Center,
                    )
                }
                if (!errorMessage.isNullOrBlank()) {
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = errorMessage,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.error,
                        textAlign = TextAlign.Center,
                    )
                }
                Spacer(Modifier.height(18.dp))
                if (apkDownload.active) {
                    val fraction = apkDownload.fraction
                    Text(
                        text = buildString {
                            append(apkDownload.phase.ifBlank { "Baixando $versionLabel…" })
                            if (fraction != null) append(" · ${(fraction * 100f).roundToInt()}%")
                        },
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.ink,
                    )
                    Spacer(Modifier.height(8.dp))
                    if (fraction != null) {
                        LinearProgressIndicator(
                            progress = { fraction },
                            modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(4.dp)),
                            color = colors.accentFill,
                            trackColor = colors.line,
                        )
                    } else {
                        LinearProgressIndicator(
                            modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(4.dp)),
                            color = colors.accentFill,
                            trackColor = colors.line,
                        )
                    }
                } else {
                    Button(
                        onClick = onUpdateClick,
                        shape = RoundedCornerShape(10.dp),
                        colors = ButtonDefaults.buttonColors(
                            containerColor = colors.accentFill,
                            contentColor = Color.White,
                        ),
                        modifier = Modifier.fillMaxWidth().height(48.dp),
                    ) {
                        Text(
                            text = "Atualizar para $versionLabel",
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}
