package com.vigia.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
        modifier = modifier.fillMaxSize().background(colors.surface),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "orders_header", contentType = "header") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text(
                        text = "Histórico de Compras",
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                        color = colors.ink,
                    )
                    Text(
                        text = "Sincronizado globalmente entre seus PCs",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.muted,
                    )
                }
                IconButton(onClick = onRefresh) {
                    Icon(Icons.Default.Refresh, contentDescription = "Atualizar", tint = colors.secondary)
                }
            }
        }

        if (state.purchaseOrders.isEmpty()) {
            item(key = "orders_empty", contentType = "empty") {
                VigiaCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "Nenhuma compra automática registrada até o momento.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted,
                    )
                }
            }
        } else {
            items(
                items = state.purchaseOrders,
                key = { it.id },
                contentType = { "purchase_order" },
            ) { order ->
                val statusUpper = order.status.uppercase()
                val (bg, fg) = when (statusUpper) {
                    "CARD_PAID", "COMPLETED" -> colors.greenWash to colors.green
                    "PIX_PENDING" -> colors.accentWash to colors.accent
                    "BLOCKED", "FAILED", "UNCERTAIN" -> colors.warningWash to colors.error
                    else -> colors.raised to colors.secondary
                }
                val storeLabel = if (order.store == "amazon") "Amazon Brasil" else "Mercado Livre"

                VigiaCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = storeLabel,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.Bold,
                            color = colors.ink,
                        )
                        VigiaPill(
                            text = VigiaFormatters.purchaseStatusLabel(order.status),
                            backgroundColor = bg,
                            contentColor = fg,
                        )
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "${VigiaFormatters.formatDateTime(order.updatedAt.ifBlank { order.createdAt })}${if (order.pcId.isNotBlank()) " · PC: ${order.pcId}" else ""}",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.muted,
                    )

                    if (order.items.isNotEmpty()) {
                        Spacer(Modifier.height(8.dp))
                        order.items.forEach { line ->
                            val linePrice = line.unitCents?.let { " · ${VigiaFormatters.formatCents(it)}" }.orEmpty()
                            Text(
                                text = "• ${line.quantity}x ${line.name.ifBlank { line.itemId ?: line.productId }}$linePrice",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.ink,
                            )
                        }
                    }

                    Spacer(Modifier.height(8.dp))
                    HorizontalDivider(color = colors.line)
                    Spacer(Modifier.height(8.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Pagamento: ${VigiaFormatters.paymentLabel(order.payment)}",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.secondary,
                        )
                        if (order.totalCents != null) {
                            Text(
                                text = "Total: ${VigiaFormatters.formatCents(order.totalCents)}",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.Bold,
                                color = colors.ink,
                            )
                        }
                    }

                    if (order.message.isNotBlank()) {
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = order.message,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.muted,
                        )
                    }

                    val pixCode = order.code?.takeIf { it.isNotBlank() }
                    val firstUrl = order.items.firstOrNull { it.url.isNotBlank() }?.url
                    if (pixCode != null || firstUrl != null) {
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (pixCode != null) {
                                Button(
                                    onClick = {
                                        val clipboard = context.getSystemService(ClipboardManager::class.java)
                                        clipboard?.setPrimaryClip(ClipData.newPlainText("PIX Vigia", pixCode))
                                        Toast.makeText(context, "Código PIX copiado!", Toast.LENGTH_SHORT).show()
                                    },
                                    shape = RoundedCornerShape(8.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.green, contentColor = Color.White),
                                ) {
                                    Icon(Icons.Default.ContentCopy, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("Copiar PIX")
                                }
                            }
                            if (firstUrl != null) {
                                OutlinedButton(
                                    onClick = {
                                        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(firstUrl))) }
                                    },
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, colors.line),
                                ) {
                                    Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.ink)
                                    Spacer(Modifier.width(6.dp))
                                    Text("Ver item", color = colors.ink)
                                }
                            }
                        }
                    }
                }
            }
        }

        item(key = "pcs_header", contentType = "header") {
            Spacer(Modifier.height(6.dp))
            Text(
                text = "Computadores e Perfis",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = colors.ink,
            )
        }

        if (state.pcs.isEmpty()) {
            item(key = "pcs_empty", contentType = "empty") {
                VigiaCard(modifier = Modifier.fillMaxWidth()) {
                    Text("Nenhum computador reportou status ainda.", style = MaterialTheme.typography.bodySmall, color = colors.muted)
                }
            }
        } else {
            items(
                items = state.pcs,
                key = { it.pcId },
                contentType = { "pc_card" },
            ) { pc ->
                VigiaCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = pc.name.ifBlank { pc.pcId },
                            style = MaterialTheme.typography.titleSmall,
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
                        Spacer(Modifier.height(2.dp))
                        Text("Vigia Desktop v${pc.appVersion}", style = MaterialTheme.typography.labelSmall, color = colors.muted)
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
    }
}
