package com.vigia.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

private fun profileLabel(key: String): String = when (key) {
    "amazonMonitor" -> "Amazon · Monitoramento"
    "amazonPurchase" -> "Amazon · Compra"
    "mlMonitor" -> "ML · Monitoramento"
    "mlPurchase" -> "ML · Compra"
    else -> key
}

private fun profileStatusLabel(status: String): String = when (status) {
    "configured" -> "Configurado"
    "open" -> "Janela aberta"
    "error" -> "Erro / Sessão expirada"
    "unconfigured" -> "Não configurado"
    else -> status
}

@Composable
fun StatusHistoryScreen(
    state: VigiaUiState,
    modifier: Modifier = Modifier,
    onRefresh: () -> Unit,
) {
    val context = LocalContext.current

    LazyColumn(
        modifier = modifier.fillMaxSize().padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("PCs e Perfis (somente leitura)", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
                IconButton(onClick = onRefresh) {
                    Icon(Icons.Default.Refresh, contentDescription = "Atualizar")
                }
            }
        }

        if (state.pcs.isEmpty()) {
            item {
                Text(
                    text = "Nenhum computador reportou status ainda.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            items(state.pcs, key = { it.pcId }) { pc ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "${pc.name.ifBlank { pc.pcId }} · ${if (pc.online) "Online" else "Offline"}",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = if (pc.online) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        if (pc.appVersion.isNotBlank()) {
                            Text("Vigia Desktop v${pc.appVersion}", style = MaterialTheme.typography.bodySmall)
                        }
                        pc.profilesStatus.forEach { (k, v) ->
                            Text(
                                text = "• ${profileLabel(k)}: ${profileStatusLabel(v)}",
                                style = MaterialTheme.typography.bodySmall,
                            )
                        }
                    }
                }
            }
        }

        item {
            Spacer(Modifier.height(6.dp))
            Text("Compras Recentes", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        }

        if (state.recentPurchases.isEmpty()) {
            item {
                Text("Nenhuma compra registrada.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else {
            items(state.recentPurchases, key = { it.claimId }) { claim ->
                val pixCode = claim.details?.get("pixCode")?.jsonPrimitive?.contentOrNull.orEmpty()
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "Status: ${claim.status} · PC: ${claim.pcId}",
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text("Produto ID: ${claim.productId}", style = MaterialTheme.typography.bodySmall)
                        if (pixCode.isNotBlank()) {
                            OutlinedButton(
                                onClick = {
                                    val clipboard = context.getSystemService(ClipboardManager::class.java)
                                    clipboard?.setPrimaryClip(ClipData.newPlainText("PIX Vigia", pixCode))
                                    Toast.makeText(context, "Código PIX copiado!", Toast.LENGTH_SHORT).show()
                                },
                            ) {
                                Icon(Icons.Default.ContentCopy, contentDescription = null)
                                Text("Copiar código PIX")
                            }
                        }
                    }
                }
            }
        }

        item {
            Spacer(Modifier.height(6.dp))
            Text("Alertas Recentes", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
        }

        if (state.recentEvents.isEmpty()) {
            item {
                Text("Nenhum alerta recente.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        } else {
            items(state.recentEvents, key = { it.eventId }) { ev ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Text(ev.eventType, fontWeight = FontWeight.SemiBold)
                        Text(ev.createdAt, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }
}
