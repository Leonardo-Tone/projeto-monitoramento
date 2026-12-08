package com.vigia.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vigia.app.data.PcDevice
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
fun ComputersSection(
    pcs: List<PcDevice>,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
    showHeader: Boolean = true,
    isOffline: Boolean = false,
    offlineReason: String? = null,
    refreshing: Boolean = false,
) {
    val colors = VigiaThemeColors.current
    val onlineCount = pcs.count { it.online }

    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (showHeader) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        imageVector = Icons.Default.Computer,
                        contentDescription = null,
                        tint = if (isOffline) colors.warning else colors.accent,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Column {
                        Text(
                            text = "Computadores e Perfis",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = colors.ink,
                        )
                        Text(
                            text = when {
                                isOffline -> offlineReason ?: "Sem conexão com o servidor"
                                onlineCount == 0 -> "Nenhum computador online no momento"
                                onlineCount == 1 -> "1 computador online"
                                else -> "$onlineCount computadores online"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = when {
                                isOffline -> colors.warning
                                onlineCount > 0 -> colors.green
                                else -> colors.muted
                            },
                        )
                    }
                }
                IconButton(onClick = onRefresh, enabled = !refreshing) {
                    Icon(
                        Icons.Default.Refresh,
                        contentDescription = "Atualizar computadores",
                        tint = if (refreshing) colors.accent else colors.secondary,
                    )
                }
            }
        }

        if (isOffline && pcs.isEmpty()) {
            VigiaCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Sem conexão no momento. Conecte o celular à internet e toque em atualizar para consultar o status dos computadores.",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.warning,
                )
            }
        } else if (pcs.isEmpty()) {
            VigiaCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = "Nenhum computador reportou status ainda. Abra o Vigia Desktop no seu PC para começar a monitorar.",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.muted,
                )
            }
        } else {
            pcs.forEach { pc ->
                PcStatusCard(pc = pc)
            }
        }
    }
}

@Composable
private fun PcStatusCard(pc: PcDevice) {
    val colors = VigiaThemeColors.current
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
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            VigiaPill(
                text = if (pc.online) "Online" else "Offline",
                backgroundColor = if (pc.online) colors.greenWash else colors.raised,
                contentColor = if (pc.online) colors.green else colors.muted,
            )
        }
        val metaParts = buildList {
            if (pc.appVersion.isNotBlank()) add("Vigia Desktop v${pc.appVersion}")
            if (!pc.lastSeenAt.isNullOrBlank()) add("Visto: ${VigiaFormatters.formatDateTime(pc.lastSeenAt)}")
        }
        if (metaParts.isNotEmpty()) {
            Spacer(Modifier.height(2.dp))
            Text(
                text = metaParts.joinToString(" · "),
                style = MaterialTheme.typography.labelSmall,
                color = colors.muted,
            )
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
