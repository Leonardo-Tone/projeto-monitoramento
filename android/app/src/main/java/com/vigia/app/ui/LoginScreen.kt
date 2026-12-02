package com.vigia.app.ui

import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

@Composable
fun LoginScreen(
    vpsUrl: String,
    loading: Boolean,
    errorMessage: String?,
    onUpdateVpsUrl: (String) -> Unit,
    onLoginClick: () -> String,
) {
    val context = LocalContext.current
    var showServerField by remember { mutableStateOf(false) }
    var serverInput by remember(vpsUrl) { mutableStateOf(vpsUrl) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            text = "Vigia",
            style = MaterialTheme.typography.headlineLarge,
            fontWeight = FontWeight.Bold,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            text = "Controle remoto e alertas do seu monitoramento.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(32.dp))

        if (loading) {
            CircularProgressIndicator()
        } else {
            Button(
                onClick = {
                    val authUrl = onLoginClick()
                    CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(authUrl))
                },
                modifier = Modifier.fillMaxWidth().height(52.dp),
            ) {
                Text("Entrar com Google")
            }
        }

        if (!errorMessage.isNullOrBlank()) {
            Spacer(Modifier.height(14.dp))
            Text(
                text = errorMessage,
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
            )
        }

        Spacer(Modifier.height(24.dp))
        TextButton(onClick = { showServerField = !showServerField }) {
            Text(if (showServerField) "Ocultar servidor VPS" else "Alterar servidor VPS")
        }

        if (showServerField) {
            OutlinedTextField(
                value = serverInput,
                onValueChange = { serverInput = it },
                label = { Text("URL do vps-server (HTTPS)") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(8.dp))
            TextButton(onClick = { onUpdateVpsUrl(serverInput) }) {
                Text("Salvar endereço")
            }
        }
    }
}
