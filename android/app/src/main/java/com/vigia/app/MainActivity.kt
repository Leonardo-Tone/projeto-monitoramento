package com.vigia.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Devices
import androidx.compose.material.icons.filled.Inventory2
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.vigia.app.ui.LoginScreen
import com.vigia.app.ui.ProductsScreen
import com.vigia.app.ui.QrPairingScreen
import com.vigia.app.ui.SettingsScreen
import com.vigia.app.ui.StatusHistoryScreen
import com.vigia.app.ui.VigiaViewModel

class MainActivity : ComponentActivity() {
    private val viewModel: VigiaViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleIncomingIntent(intent)

        setContent {
            MaterialTheme {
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
                    if (!code.isNullOrBlank()) {
                        viewModel.handleOAuthCallback(code)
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
        LoginScreen(
            vpsUrl = state.vpsUrl,
            loading = state.loading,
            errorMessage = state.errorMessage,
            onUpdateVpsUrl = viewModel::updateVpsUrl,
            onLoginClick = { viewModel.api.buildGoogleLoginUrl() },
        )
        return
    }

    if (!state.paired) {
        QrPairingScreen(
            userEmail = state.user?.email.orEmpty(),
            loading = state.loading,
            errorMessage = state.errorMessage,
            onQrScanned = viewModel::pairWithQrRaw,
            onLogout = viewModel::logout,
        )
        return
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(
                    selected = selectedTab == 0,
                    onClick = { selectedTab = 0 },
                    icon = { Icon(Icons.Default.Inventory2, contentDescription = "Produtos") },
                    label = { Text("Produtos") },
                )
                NavigationBarItem(
                    selected = selectedTab == 1,
                    onClick = { selectedTab = 1 },
                    icon = { Icon(Icons.Default.Devices, contentDescription = "Status") },
                    label = { Text("PCs & Histórico") },
                )
                NavigationBarItem(
                    selected = selectedTab == 2,
                    onClick = { selectedTab = 2 },
                    icon = { Icon(Icons.Default.Settings, contentDescription = "Configurações") },
                    label = { Text("Configurações") },
                )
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
