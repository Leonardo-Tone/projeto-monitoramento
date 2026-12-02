package com.vigia.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vigia.app.ui.theme.VigiaCard
import com.vigia.app.ui.theme.VigiaPill
import com.vigia.app.ui.theme.VigiaThemeColors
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
    val colors = VigiaThemeColors.current

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .background(colors.surface)
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "pcs_header") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "PCs e Perfis",
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    color = colors.ink,
                )
                IconButton(onClick = onRefresh) {
                    Icon(Icons.Default.Refresh, contentDescription = "Atualizar", tint = colors.secondary)
                }
            }
        }

        if (state.pcs.isEmpty()) {
            item(key = "pcs_empty") {
                VigiaCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "Nenhum computador reportou status ainda.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted,
                    )
                }
            }
        } else {
            items(state.pcs, key = { it.pcId }) { pc ->
                VigiaCard(modifier = Modifier.fillMaxWidth().animateItem()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = pc.name.ifBlank { pc.pcId },
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.ink,
                        )
                        VigiaPill(
                            text = if (pc.online) "Online" else "Offline",
                            backgroundColor = if (pc.online) colors.greenWash else colors.raised,
                            contentColor = if (pc.online) colors.green else colors.muted,
                        )
                    }
                    if (pc.appVersion.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text("Vigia Desktop v${pc.appVersion}", style = MaterialTheme.typography.bodySmall, color = colors.muted)
                    }
                    if (pc.profilesStatus.isNotEmpty()) {
                        Spacer(Modifier.height(8.dp))
                        pc.profilesStatus.forEach { (k, v) ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 2.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(profileLabel(k), style = MaterialTheme.typography.bodySmall, color = colors.secondary)
                                val (bg, fg) = when (v) {
                                    "configured" -> colors.greenWash to colors.green
                                    "error" -> colors.warningWash to colors.error
                                    else -> colors.raised to colors.muted
                                }
                                VigiaPill(text = profileStatusLabel(v), backgroundColor = bg, contentColor = fg)
                            }
                        }
                    }
                }
            }
        }

        item(key = "purchases_header") {
            Spacer(Modifier.height(4.dp))
            Text("Compras Recentes", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = colors.ink)
        }

        if (state.recentPurchases.isEmpty()) {
            item(key = "purchases_empty") {
                Text("Nenhuma compra registrada.", style = MaterialTheme.typography.bodySmall, color = colors.muted)
            }
        } else {
            items(state.recentPurchases, key = { it.claimId }) { claim ->
                val pixCode = claim.details?.get("pixCode")?.jsonPrimitive?.contentOrNull.orEmpty()
                VigiaCard(modifier = Modifier.fillMaxWidth().animateItem()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("PC: ${claim.pcId}", fontWeight = FontWeight.SemiBold, color = colors.ink)
                        val (bg, fg) = when (claim.status) {
                            "completed" -> colors.greenWash to colors.green
                            "pix_pending" -> colors.accentWash to colors.accent
                            "failed" -> colors.warningWash to colors.error
                            else -> colors.raised to colors.muted
                        }
                        VigiaPill(text = claim.status, backgroundColor = bg, contentColor = fg)
                    }
                    Spacer(Modifier.height(4.dp))
                    Text("Produto: ${claim.productId}", style = MaterialTheme.typography.bodySmall, color = colors.secondary)
                    if (pixCode.isNotBlank()) {
                        Spacer(Modifier.height(10.dp))
                        Button(
                            onClick = {
                                val clipboard = context.getSystemService(ClipboardManager::class.java)
                                clipboard?.setPrimaryClip(ClipData.newPlainText("PIX Vigia", pixCode))
                                Toast.makeText(context, "Código PIX copiado!", Toast.LENGTH_SHORT).show()
                            },
                            shape = RoundedCornerShape(8.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = colors.green, contentColor = Color.White),
                        ) {
                            Icon(Icons.Default.ContentCopy, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text("Copiar código PIX")
                        }
                    }
                }
            }
        }

        item(key = "events_header") {
            Spacer(Modifier.height(4.dp))
            Text("Alertas Recentes", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, color = colors.ink)
        }

        if (state.recentEvents.isEmpty()) {
            item(key = "events_empty") {
                Text("Nenhum alerta recente.", style = MaterialTheme.typography.bodySmall, color = colors.muted)
            }
        } else {
            items(state.recentEvents, key = { it.eventId }) { ev ->
                VigiaCard(modifier = Modifier.fillMaxWidth().animateItem()) {
                    Text(ev.eventType, fontWeight = FontWeight.SemiBold, color = colors.ink)
                    Text(ev.createdAt, style = MaterialTheme.typography.bodySmall, color = colors.muted)
                }
            }
        }
    }
}
