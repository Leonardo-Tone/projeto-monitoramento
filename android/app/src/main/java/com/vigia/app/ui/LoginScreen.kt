package com.vigia.app.ui

import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vigia.app.ui.theme.VigiaCard
import com.vigia.app.ui.theme.VigiaPill
import com.vigia.app.ui.theme.VigiaThemeColors

@Composable
fun LoginScreen(
    vpsUrl: String,
    loading: Boolean,
    errorMessage: String?,
    onUpdateVpsUrl: (String) -> Unit,
    onLoginClick: () -> String,
) {
    val context = LocalContext.current
    val colors = VigiaThemeColors.current
    var showServerField by remember { mutableStateOf(false) }
    var serverInput by remember(vpsUrl) { mutableStateOf(vpsUrl) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.surface)
            .statusBarsPadding()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        VigiaCard(modifier = Modifier.fillMaxWidth()) {
            VigiaPill(
                text = "Vigia · Autenticação",
                backgroundColor = colors.accentWash,
                contentColor = colors.accent,
            )
            Spacer(Modifier.height(14.dp))
            Text(
                text = "Entrar no Vigia",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
                color = colors.ink,
            )
            Spacer(Modifier.height(6.dp))
            Text(
                text = "Gerencie seus produtos, controle o monitoramento dos seus computadores e receba alertas instantâneos.",
                style = MaterialTheme.typography.bodyMedium,
                color = colors.secondary,
            )
            Spacer(Modifier.height(24.dp))

            if (loading) {
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    CircularProgressIndicator(color = colors.accentFill)
                }
            } else {
                Button(
                    onClick = {
                        val authUrl = onLoginClick()
                        CustomTabsIntent.Builder().build().launchUrl(context, Uri.parse(authUrl))
                    },
                    shape = RoundedCornerShape(8.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = colors.accentFill,
                        contentColor = Color.White,
                    ),
                    modifier = Modifier.fillMaxWidth().height(48.dp),
                ) {
                    Text("Entrar com Google", fontWeight = FontWeight.SemiBold)
                }
            }

            if (!errorMessage.isNullOrBlank()) {
                Spacer(Modifier.height(14.dp))
                Text(
                    text = errorMessage,
                    color = colors.error,
                    style = MaterialTheme.typography.bodySmall,
                )
            }

            Spacer(Modifier.height(16.dp))
            HorizontalDivider(color = colors.line)
            Spacer(Modifier.height(6.dp))

            TextButton(
                onClick = { showServerField = !showServerField },
                modifier = Modifier.align(Alignment.CenterHorizontally),
            ) {
                Text(
                    text = if (showServerField) "Ocultar servidor" else "Configurar servidor VPS",
                    color = colors.muted,
                )
            }

            if (showServerField) {
                Spacer(Modifier.height(6.dp))
                OutlinedTextField(
                    value = serverInput,
                    onValueChange = { serverInput = it },
                    label = { Text("URL do servidor VPS (HTTPS)") },
                    singleLine = true,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
                Spacer(Modifier.height(8.dp))
                OutlinedButton(
                    onClick = { onUpdateVpsUrl(serverInput) },
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Salvar endereço", color = colors.ink)
                }
            }
        }
    }
}
