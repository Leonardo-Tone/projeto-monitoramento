package com.vigia.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.vigia.app.ui.LoginScreen
import com.vigia.app.ui.ProductsScreen
import com.vigia.app.ui.QrPairingScreen
import com.vigia.app.ui.SettingsScreen
import com.vigia.app.ui.StatusHistoryScreen
import com.vigia.app.ui.VigiaViewModel
import com.vigia.app.ui.theme.VigiaTheme
import com.vigia.app.ui.theme.VigiaThemeColors

class MainActivity : ComponentActivity() {
    private val viewModel: VigiaViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleIncomingIntent(intent)

        setContent {
            VigiaTheme {
                VigiaRoot(viewModel)
            }
        }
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

@Composable
private fun VigiaRoot(viewModel: VigiaViewModel) {
    val state by viewModel.uiState.collectAsState()
    val colors = VigiaThemeColors.current
    val snackbarHostState = remember { SnackbarHostState() }
    var selectedTab by remember { mutableIntStateOf(0) }

    LaunchedEffect(state.statusMessage, state.errorMessage) {
        val msg = state.errorMessage ?: state.statusMessage
        if (!msg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(msg)
            viewModel.clearMessages()
        }
    }

    if (!state.authenticated) {
        Surface(color = colors.surface) {
            LoginScreen(
                vpsUrl = state.vpsUrl,
                loading = state.loading,
                errorMessage = state.errorMessage,
                onUpdateVpsUrl = viewModel::updateVpsUrl,
                onLoginClick = { viewModel.api.buildGoogleLoginUrl() },
            )
        }
        return
    }

    if (!state.paired) {
        Surface(color = colors.surface) {
            QrPairingScreen(
                userEmail = state.user?.email.orEmpty(),
                loading = state.loading,
                errorMessage = state.errorMessage,
                onQrScanned = viewModel::pairWithQrRaw,
                onLogout = viewModel::logout,
            )
        }
        return
    }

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
                        icon = { Icon(Icons.Default.Devices, contentDescription = "Status") },
                        label = { Text("PCs & Histórico") },
                        colors = navItemColors,
                    )
                    NavigationBarItem(
                        selected = selectedTab == 2,
                        onClick = { selectedTab = 2 },
                        icon = { Icon(Icons.Default.Settings, contentDescription = "Configurações") },
                        label = { Text("Configurações") },
                        colors = navItemColors,
                    )
                }
            }
        },
    ) { innerPadding ->
        when (selectedTab) {
            0 -> ProductsScreen(
                state = state,
                modifier = Modifier.padding(innerPadding),
                onToggleMonitoring = viewModel::toggleMonitoring,
                onRefresh = viewModel::refreshAll,
                onSaveProduct = viewModel::upsertProduct,
                onRemoveProduct = viewModel::removeProduct,
                onConsumeShareUrl = viewModel::consumeIncomingShareUrl,
            )
            1 -> StatusHistoryScreen(
                state = state,
                modifier = Modifier.padding(innerPadding),
                onRefresh = viewModel::refreshAll,
            )
            else -> SettingsScreen(
                state = state,
                modifier = Modifier.padding(innerPadding),
                onUpdateInterval = viewModel::updateMonitoringInterval,
                onSaveSettings = viewModel::saveSettings,
                onCheckApkUpdate = viewModel::checkForApkUpdate,
                onInstallApk = viewModel::downloadAndInstallApk,
                onLogout = viewModel::logout,
            )
        }
    }
}
