package com.vigia.app.ui

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.vigia.app.BuildConfig
import com.vigia.app.data.PurchaseSettings
import com.vigia.app.data.UpdateManifest
import com.vigia.app.data.VigiaSettings
import com.vigia.app.notifications.AlarmDispatcher
import com.vigia.app.notifications.AlarmPayload
import com.vigia.app.notifications.ExtremeAlarmService
import com.vigia.app.ui.theme.VigiaCard
import com.vigia.app.ui.theme.VigiaPill
import com.vigia.app.ui.theme.VigiaThemeColors
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.roundToLong

private val settingsTabs = listOf("Geral", "Disponibilidade", "Compras", "Alertas")

private val mlReputationOptions = listOf(
    "5_green" to "Verde (máxima)",
    "4_light_green" to "Verde-claro ou superior",
    "3_yellow" to "Amarelo ou superior",
    "2_orange" to "Laranja ou superior",
    "1_red" to "Vermelho ou superior (reputação conhecida)",
)

private val mlLeaderOptions = listOf(
    "silver" to "MercadoLíder (qualquer medalha)",
    "gold" to "MercadoLíder Gold ou Platinum",
    "platinum" to "MercadoLíder Platinum",
)

private val mlMatchModeOptions = listOf(
    "all" to "Exigir os dois: reputação E MercadoLíder",
    "any" to "Aceitar qualquer um: reputação OU MercadoLíder",
)

private val alarmEvents = listOf(
    "ALVO_ATINGIDO" to "Preço abaixo do alvo",
    "PIX_GERADO" to "PIX gerado aguardando pagamento",
    "COMPRA_REALIZADA" to "Compra automática concluída",
    "DISPONIBILIDADE_CONFIRMADA" to "Produto voltou a ficar disponível",
    "PERFIL_SESSAO_EXPIRADA" to "Sessão expirada no PC",
)

private val alarmLevels = listOf(
    "normal" to "Normal",
    "persistent" to "Persistente",
    "strong" to "Forte",
    "extreme" to "Extremo (chamada)",
)

private fun formatCentsInput(cents: Long?): String {
    if (cents == null) return ""
    val value = cents / 100.0
    return String.format(Locale("pt", "BR"), "%.2f", value)
}

private fun parseMoneyToCents(raw: String): Long? {
    val clean = raw.trim().replace("R$", "").replace(" ", "").replace(".", "").replace(",", ".")
    if (clean.isEmpty()) return null
    val parsed = clean.toDoubleOrNull() ?: return null
    if (parsed < 0.0) return null
    return (parsed * 100.0).roundToLong()
}

private fun formatMegabytes(bytes: Long): String {
    val mb = bytes.coerceAtLeast(0L) / (1024.0 * 1024.0)
    return String.format(Locale("pt", "BR"), "%.1f MB", mb)
}

@Composable
fun SettingsScreen(
    state: VigiaUiState,
    modifier: Modifier = Modifier,
    onUpdateInterval: (Int) -> Unit,
    onSaveSettings: (VigiaSettings) -> Unit,
    onRefresh: () -> Unit,
    onCheckApkUpdate: () -> Unit,
    onInstallApk: (UpdateManifest) -> Unit,
    onScheduleTestNotification: (level: String, delaySeconds: Int) -> Unit,
    onCancelTestNotification: () -> Unit,
    onNotifyMessage: (String, Boolean) -> Unit,
    onLogout: () -> Unit,
) {
    val context = LocalContext.current
    val colors = VigiaThemeColors.current
    val alarmRunning by ExtremeAlarmService.isRunning.collectAsState()

    var selectedSubTab by remember { mutableIntStateOf(0) }
    var draft by remember(state.settings) { mutableStateOf(state.settings) }
    var amazonMaxShipText by remember(state.settings.amazon.purchase.maxShippingCents) {
        mutableStateOf(formatCentsInput(state.settings.amazon.purchase.maxShippingCents))
    }
    var mlMaxShipText by remember(state.settings.ml.purchase.maxShippingCents) {
        mutableStateOf(formatCentsInput(state.settings.ml.purchase.maxShippingCents))
    }
    val isAdmin = state.user?.role == "admin"
    var intervalSlider by remember(state.monitoring.intervalSeconds, isAdmin) {
        mutableFloatStateOf(
            if (isAdmin) {
                state.monitoring.intervalSeconds.coerceIn(1, 120).toFloat()
            } else {
                state.monitoring.intervalSeconds.coerceIn(15, 120).toFloat()
            },
        )
    }
    var pendingTestLevel by remember { mutableStateOf<String?>(null) }
    var selectedTestDelaySec by remember { mutableIntStateOf(5) }

    val hasUnsavedChanges = draft != state.settings

    val triggerTestNotification = { level: String ->
        onScheduleTestNotification(level, selectedTestDelaySec)
    }

    val notifPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        val level = pendingTestLevel
        pendingTestLevel = null
        if (granted && level != null) {
            triggerTestNotification(level)
        } else if (!granted) {
            onNotifyMessage("Permissão de notificação negada nas configurações do Android.", true)
        }
    }

    val requestOrRunTest = { level: String ->
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled() &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
        ) {
            pendingTestLevel = level
            notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            triggerTestNotification(level)
        }
    }

    Column(
        modifier = modifier
            .fillMaxSize()
            .background(colors.surface),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 8.dp),
        ) {
            Text(
                text = "Ajustes",
                style = MaterialTheme.typography.headlineSmall,
                fontWeight = FontWeight.Bold,
                color = colors.ink,
            )
            Spacer(Modifier.height(10.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                settingsTabs.forEachIndexed { idx, title ->
                    val selected = selectedSubTab == idx
                    val shape = RoundedCornerShape(9.dp)
                    Box(
                        modifier = Modifier
                            .clip(shape)
                            .background(if (selected) colors.accentWash else colors.paper)
                            .border(
                                width = 1.dp,
                                color = if (selected) colors.accentFill else colors.line,
                                shape = shape,
                            )
                            .clickable { selectedSubTab = idx }
                            .padding(horizontal = 14.dp, vertical = 9.dp),
                    ) {
                        Text(
                            text = title,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                            color = if (selected) colors.accent else colors.secondary,
                        )
                    }
                }
            }
        }

        AnimatedContent(
            targetState = selectedSubTab,
            transitionSpec = { fadeIn(tween(150)) togetherWith fadeOut(tween(100)) },
            label = "settings_subtab",
            modifier = Modifier.weight(1f),
        ) { tab ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                when (tab) {
                    // 0: GERAL (Intervalo Multi-PC, Computadores, Atualização com progresso, Conta)
                    0 -> {
                        VigiaCard(modifier = Modifier.fillMaxWidth()) {
                            Text("Intervalo de monitoramento (Multi-PC)", fontWeight = FontWeight.SemiBold, color = colors.ink)
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = if (isAdmin) {
                                    "${intervalSlider.roundToInt()} segundos por computador (mínimo 1 s · admin)"
                                } else {
                                    "${intervalSlider.roundToInt()} segundos por computador (mínimo 15 s · máximo 2 min)"
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.secondary,
                            )
                            Slider(
                                value = intervalSlider,
                                onValueChange = { intervalSlider = it },
                                valueRange = if (isAdmin) 1f..120f else 15f..120f,
                                steps = if (isAdmin) 118 else 20,
                                colors = SliderDefaults.colors(
                                    thumbColor = colors.accentFill,
                                    activeTrackColor = colors.accentFill,
                                ),
                            )
                            OutlinedButton(
                                onClick = { onUpdateInterval(intervalSlider.roundToInt()) },
                                shape = RoundedCornerShape(8.dp),
                                border = BorderStroke(1.dp, colors.line),
                            ) {
                                Text("Aplicar intervalo", color = colors.ink)
                            }
                        }

                        // Computadores conectados (agora em seu lugar dedicado)
                        ComputersSection(
                            pcs = state.pcs,
                            onRefresh = onRefresh,
                            isOffline = state.isOffline,
                            offlineReason = state.offlineReason,
                            refreshing = state.refreshing,
                        )

                        // Atualização do App (com barra de progresso real) e Conta
                        VigiaCard(modifier = Modifier.fillMaxWidth()) {
                            Text("Aplicativo & Conta", fontWeight = FontWeight.SemiBold, color = colors.ink)
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = "Vigia Android v${BuildConfig.VERSION_NAME} · ${state.user?.email.orEmpty()}",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.muted,
                            )
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(
                                    onClick = onCheckApkUpdate,
                                    enabled = !state.apkDownload.active,
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, colors.line),
                                ) { Text("Buscar atualização", color = colors.ink) }
                                TextButton(
                                    onClick = onLogout,
                                    enabled = !state.apkDownload.active,
                                ) { Text("Sair da conta", color = colors.error) }
                            }

                            AnimatedVisibility(visible = state.availableUpdate != null) {
                                state.availableUpdate?.let { manifest ->
                                    Column(modifier = Modifier.fillMaxWidth().padding(top = 10.dp)) {
                                        if (!manifest.notes.isNullOrBlank()) {
                                            Text(
                                                text = manifest.notes,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.secondary,
                                            )
                                            Spacer(Modifier.height(8.dp))
                                        }
                                        Button(
                                            onClick = { onInstallApk(manifest) },
                                            enabled = !state.apkDownload.active,
                                            shape = RoundedCornerShape(8.dp),
                                            colors = ButtonDefaults.buttonColors(
                                                containerColor = colors.green,
                                                contentColor = Color.White,
                                                disabledContainerColor = colors.line,
                                                disabledContentColor = colors.muted,
                                            ),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Text(
                                                if (state.apkDownload.active) {
                                                    "Baixando atualização…"
                                                } else {
                                                    "Baixar e instalar v${manifest.version}"
                                                },
                                            )
                                        }
                                    }
                                }
                            }

                            // Barra de feedback real do carregamento do download
                            AnimatedVisibility(visible = state.apkDownload.active) {
                                val dl = state.apkDownload
                                val fraction = dl.fraction
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(top = 12.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(colors.raised)
                                        .border(1.dp, colors.line, RoundedCornerShape(8.dp))
                                        .padding(12.dp),
                                ) {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = dl.phase.ifBlank { "Baixando atualização…" },
                                            style = MaterialTheme.typography.labelLarge,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.ink,
                                            modifier = Modifier.weight(1f),
                                        )
                                        if (fraction != null) {
                                            Text(
                                                text = "${(fraction * 100f).roundToInt()}%",
                                                style = MaterialTheme.typography.labelLarge,
                                                fontWeight = FontWeight.Bold,
                                                color = colors.accent,
                                            )
                                        }
                                    }
                                    Spacer(Modifier.height(8.dp))
                                    if (fraction != null) {
                                        LinearProgressIndicator(
                                            progress = { fraction },
                                            modifier = Modifier.fillMaxWidth().height(7.dp).clip(RoundedCornerShape(4.dp)),
                                            color = colors.accentFill,
                                            trackColor = colors.line,
                                        )
                                    } else {
                                        LinearProgressIndicator(
                                            modifier = Modifier.fillMaxWidth().height(7.dp).clip(RoundedCornerShape(4.dp)),
                                            color = colors.accentFill,
                                            trackColor = colors.line,
                                        )
                                    }
                                    if (dl.totalBytes > 0L) {
                                        Spacer(Modifier.height(6.dp))
                                        Text(
                                            text = "${formatMegabytes(dl.downloadedBytes)} de ${formatMegabytes(dl.totalBytes)}",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.muted,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    // 1: DISPONIBILIDADE (Paridade completa com Desktop)
                    1 -> {
                        if (state.monitoring.running) {
                            VigiaCard(
                                modifier = Modifier.fillMaxWidth(),
                                containerColor = colors.warningWash,
                                borderColor = colors.warning.copy(alpha = 0.4f),
                            ) {
                                Text(
                                    text = "O monitoramento está ativo. Alterações salvas passam a valer nas próximas leituras dos PCs.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.warning,
                                )
                            }
                        }

                        VigiaCard(modifier = Modifier.fillMaxWidth()) {
                            VigiaPill(text = "Amazon Brasil", backgroundColor = colors.raised, contentColor = colors.ink)
                            Spacer(Modifier.height(10.dp))
                            SettingSwitchRow(
                                label = "Considerar apenas produtos vendidos e entregues pela Amazon",
                                checked = draft.amazon.onlyAmazon,
                                onCheckedChange = { draft = draft.copy(amazon = draft.amazon.copy(onlyAmazon = it)) },
                            )
                            Text(
                                text = "Quando marcado, ofertas de terceiros não entram como disponíveis, mesmo quando enviadas pela Amazon.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.muted,
                            )
                        }

                        VigiaCard(modifier = Modifier.fillMaxWidth()) {
                            VigiaPill(text = "Mercado Livre Brasil", backgroundColor = colors.warningWash, contentColor = colors.warning)
                            Spacer(Modifier.height(10.dp))

                            SettingSwitchRow(
                                label = "Exigir reputação mínima do vendedor",
                                checked = draft.ml.requireReputation,
                                onCheckedChange = { draft = draft.copy(ml = draft.ml.copy(requireReputation = it)) },
                            )
                            AnimatedVisibility(visible = draft.ml.requireReputation) {
                                Column(modifier = Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 8.dp)) {
                                    DropdownSettingSelector(
                                        prefix = "Reputação mínima",
                                        current = draft.ml.minReputation,
                                        options = mlReputationOptions,
                                        onSelect = { draft = draft.copy(ml = draft.ml.copy(minReputation = it)) },
                                    )
                                    Spacer(Modifier.height(4.dp))
                                    Text(
                                        text = "O nível escolhido e os superiores são aceitos; vendedores sem reputação conhecida são ignorados.",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.muted,
                                    )
                                }
                            }

                            HorizontalDivider(color = colors.line, modifier = Modifier.padding(vertical = 8.dp))

                            SettingSwitchRow(
                                label = "Exigir selo MercadoLíder",
                                checked = draft.ml.requireLeader,
                                onCheckedChange = { draft = draft.copy(ml = draft.ml.copy(requireLeader = it)) },
                            )
                            AnimatedVisibility(visible = draft.ml.requireLeader) {
                                Column(modifier = Modifier.fillMaxWidth().padding(top = 6.dp, bottom = 8.dp)) {
                                    DropdownSettingSelector(
                                        prefix = "Medalha mínima",
                                        current = draft.ml.minLeader,
                                        options = mlLeaderOptions,
                                        onSelect = { draft = draft.copy(ml = draft.ml.copy(minLeader = it)) },
                                    )
                                }
                            }

                            AnimatedVisibility(visible = draft.ml.requireReputation && draft.ml.requireLeader) {
                                Column(modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
                                    HorizontalDivider(color = colors.line, modifier = Modifier.padding(bottom = 10.dp))
                                    DropdownSettingSelector(
                                        prefix = "Combinação",
                                        current = draft.ml.matchMode,
                                        options = mlMatchModeOptions,
                                        onSelect = { draft = draft.copy(ml = draft.ml.copy(matchMode = it)) },
                                    )
                                    Spacer(Modifier.height(4.dp))
                                    Text(
                                        text = "Escolha se o vendedor precisa atender aos dois critérios simultaneamente ou a pelo menos um.",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.muted,
                                    )
                                }
                            }
                        }

                        SaveSettingsButton(
                            hasUnsavedChanges = hasUnsavedChanges,
                            onSave = { onSaveSettings(draft) },
                        )
                    }

                    // 2: COMPRAS (Compra automática + Frete completo)
                    2 -> {
                        PurchaseSettingsCard(
                            badgeText = "Amazon Brasil",
                            badgeBg = colors.raised,
                            badgeFg = colors.ink,
                            purchase = draft.amazon.purchase,
                            maxShipText = amazonMaxShipText,
                            onMaxShipTextChange = { text ->
                                amazonMaxShipText = text
                                draft = draft.copy(
                                    amazon = draft.amazon.copy(
                                        purchase = draft.amazon.purchase.copy(maxShippingCents = parseMoneyToCents(text)),
                                    ),
                                )
                            },
                            paymentOptions = listOf(
                                "pix" to "Pix (manual)",
                                "credit_card" to "Cartão salvo (à vista)",
                            ),
                            onUpdate = { updated ->
                                draft = draft.copy(amazon = draft.amazon.copy(purchase = updated))
                            },
                        )

                        PurchaseSettingsCard(
                            badgeText = "Mercado Livre Brasil",
                            badgeBg = colors.warningWash,
                            badgeFg = colors.warning,
                            purchase = draft.ml.purchase,
                            maxShipText = mlMaxShipText,
                            onMaxShipTextChange = { text ->
                                mlMaxShipText = text
                                draft = draft.copy(
                                    ml = draft.ml.copy(
                                        purchase = draft.ml.purchase.copy(maxShippingCents = parseMoneyToCents(text)),
                                    ),
                                )
                            },
                            paymentOptions = listOf(
                                "pix" to "Pix (manual)",
                                "credit_card" to "Cartão salvo (à vista)",
                                "pix_with_discount" to "Pix c/ desconto, senão cartão",
                            ),
                            onUpdate = { updated ->
                                draft = draft.copy(ml = draft.ml.copy(purchase = updated))
                            },
                        )

                        SaveSettingsButton(
                            hasUnsavedChanges = hasUnsavedChanges,
                            onSave = { onSaveSettings(draft) },
                        )
                    }

                    // 3: ALERTAS (Níveis por evento + Testador individual + Permissões)
                    else -> {
                        VigiaCard(modifier = Modifier.fillMaxWidth()) {
                            Text("Níveis de Notificação por Evento", fontWeight = FontWeight.SemiBold, color = colors.ink)
                            Spacer(Modifier.height(8.dp))
                            alarmEvents.forEach { (eventKey, eventLabel) ->
                                var expanded by remember { mutableStateOf(false) }
                                val current = draft.notifications.levels[eventKey] ?: "normal"
                                val currentLabel = alarmLevels.firstOrNull { it.first == current }?.second ?: current
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(eventLabel, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = colors.secondary)
                                    Box {
                                        TextButton(onClick = { expanded = true }) {
                                            Text(currentLabel, color = colors.accent, fontWeight = FontWeight.SemiBold)
                                        }
                                        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                                            alarmLevels.forEach { (lvl, lbl) ->
                                                DropdownMenuItem(
                                                    text = { Text(lbl) },
                                                    onClick = {
                                                        val updatedLevels = draft.notifications.levels.toMutableMap()
                                                        updatedLevels[eventKey] = lvl
                                                        draft = draft.copy(notifications = draft.notifications.copy(levels = updatedLevels))
                                                        expanded = false
                                                    },
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            Spacer(Modifier.height(8.dp))
                            HorizontalDivider(color = colors.line)
                            Spacer(Modifier.height(10.dp))

                            Text("Testar cada nível de notificação", fontWeight = FontWeight.SemiBold, color = colors.ink)
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = "Com atraso (ex.: 5 s), você pode sair do app ou bloquear a tela para testar o alerta real enviado pelo servidor.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.muted,
                            )
                            Spacer(Modifier.height(10.dp))

                            Row(
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                            ) {
                                val delayOptions = listOf(5 to "5 s", 10 to "10 s", 15 to "15 s", 0 to "Agora")
                                delayOptions.forEach { (sec, label) ->
                                    val selected = selectedTestDelaySec == sec
                                    FilterChip(
                                        selected = selected,
                                        onClick = { selectedTestDelaySec = sec },
                                        label = { Text(label) },
                                        colors = FilterChipDefaults.filterChipColors(
                                            selectedContainerColor = colors.ink,
                                            selectedLabelColor = colors.paper,
                                            containerColor = colors.paper,
                                            labelColor = colors.secondary,
                                        ),
                                        border = FilterChipDefaults.filterChipBorder(true, selected, borderColor = colors.line),
                                    )
                                }
                            }

                            AnimatedVisibility(visible = state.pendingNotificationTest != null) {
                                state.pendingNotificationTest?.let { pending ->
                                    Column(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(top = 10.dp)
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(colors.accentWash)
                                            .border(1.dp, colors.accentFill.copy(alpha = 0.45f), RoundedCornerShape(10.dp))
                                            .padding(12.dp),
                                    ) {
                                        Text(
                                            text = "Disparando ${pending.label} em ${pending.remainingSeconds} s…",
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.Bold,
                                            color = colors.accent,
                                        )
                                        Spacer(Modifier.height(4.dp))
                                        Text(
                                            text = if (pending.mode == "fcm") {
                                                "Saia do app ou bloqueie a tela agora para testar o alerta real via servidor (FCM)."
                                            } else {
                                                "Saia do app ou bloqueie a tela agora para testar em segundo plano."
                                            },
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.secondary,
                                        )
                                        Spacer(Modifier.height(10.dp))
                                        Row(
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Button(
                                                onClick = { (context as? Activity)?.moveTaskToBack(true) },
                                                shape = RoundedCornerShape(8.dp),
                                                colors = ButtonDefaults.buttonColors(
                                                    containerColor = colors.accentFill,
                                                    contentColor = Color.White,
                                                ),
                                                modifier = Modifier.weight(1f),
                                            ) {
                                                Text("Minimizar app", fontWeight = FontWeight.SemiBold)
                                            }
                                            OutlinedButton(
                                                onClick = onCancelTestNotification,
                                                shape = RoundedCornerShape(8.dp),
                                                border = BorderStroke(1.dp, colors.line),
                                            ) {
                                                Text("Cancelar", color = colors.secondary)
                                            }
                                        }
                                    }
                                }
                            }
                            Spacer(Modifier.height(10.dp))

                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                OutlinedButton(
                                    onClick = { requestOrRunTest("normal") },
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, colors.line),
                                    modifier = Modifier.weight(1f),
                                ) { Text("Normal", color = colors.ink) }

                                OutlinedButton(
                                    onClick = { requestOrRunTest("persistent") },
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, colors.line),
                                    modifier = Modifier.weight(1f),
                                ) { Text("Persistente", color = colors.ink) }
                            }
                            Spacer(Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                OutlinedButton(
                                    onClick = { requestOrRunTest("strong") },
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, colors.warning),
                                    modifier = Modifier.weight(1f),
                                ) { Text("Forte", color = colors.warning) }

                                OutlinedButton(
                                    onClick = {
                                        if (alarmRunning) {
                                            AlarmDispatcher.stopExtremeAlarm(context)
                                        } else {
                                            requestOrRunTest("extreme")
                                        }
                                    },
                                    shape = RoundedCornerShape(8.dp),
                                    border = BorderStroke(1.dp, if (alarmRunning) colors.error else colors.accentFill),
                                    modifier = Modifier.weight(1f),
                                ) {
                                    Text(
                                        text = if (alarmRunning) "Silenciar" else "Extremo",
                                        color = if (alarmRunning) colors.error else colors.accent,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }

                            Spacer(Modifier.height(10.dp))
                            OutlinedButton(
                                onClick = {
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                                        notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                                    }
                                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                                        runCatching {
                                            context.startActivity(
                                                Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                                                    data = Uri.parse("package:${context.packageName}")
                                                },
                                            )
                                        }
                                    }
                                },
                                shape = RoundedCornerShape(8.dp),
                                border = BorderStroke(1.dp, colors.line),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text("Revisar permissões do Android (Tela Cheia / Notificações)", color = colors.secondary)
                            }
                        }

                        SaveSettingsButton(
                            hasUnsavedChanges = hasUnsavedChanges,
                            onSave = { onSaveSettings(draft) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PurchaseSettingsCard(
    badgeText: String,
    badgeBg: Color,
    badgeFg: Color,
    purchase: PurchaseSettings,
    maxShipText: String,
    onMaxShipTextChange: (String) -> Unit,
    paymentOptions: List<Pair<String, String>>,
    onUpdate: (PurchaseSettings) -> Unit,
) {
    val colors = VigiaThemeColors.current
    VigiaCard(modifier = Modifier.fillMaxWidth()) {
        VigiaPill(text = badgeText, backgroundColor = badgeBg, contentColor = badgeFg)
        Spacer(Modifier.height(10.dp))
        SettingSwitchRow(
            label = "Ativar compra automática",
            checked = purchase.enabled,
            onCheckedChange = { onUpdate(purchase.copy(enabled = it)) },
        )
        Spacer(Modifier.height(6.dp))
        DropdownSettingSelector(
            prefix = "Pagamento",
            current = purchase.paymentMethod,
            options = paymentOptions,
            onSelect = { method ->
                onUpdate(
                    purchase.copy(
                        paymentMethod = method,
                        cardLastFour = if (method == "pix") null else purchase.cardLastFour,
                    ),
                )
            },
        )
        AnimatedVisibility(visible = purchase.paymentMethod != "pix") {
            OutlinedTextField(
                value = purchase.cardLastFour.orEmpty(),
                onValueChange = { v ->
                    onUpdate(purchase.copy(cardLastFour = v.filter(Char::isDigit).take(4).ifBlank { null }))
                },
                label = { Text("4 últimos dígitos do cartão salvo") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
            )
        }

        HorizontalDivider(color = colors.line, modifier = Modifier.padding(vertical = 10.dp))
        Text("Regras de frete", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = colors.ink)
        Spacer(Modifier.height(4.dp))
        SettingSwitchRow(
            label = "Exigir frete grátis",
            checked = purchase.freeShippingOnly,
            onCheckedChange = { onUpdate(purchase.copy(freeShippingOnly = it)) },
        )
        OutlinedTextField(
            value = maxShipText,
            onValueChange = onMaxShipTextChange,
            label = { Text("Teto de frete por pedido (R$)") },
            placeholder = { Text("Em branco = sem teto") },
            supportingText = { Text("Use 0 para exigir frete zero. Em branco, sem teto adicional.") },
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
            singleLine = true,
            shape = RoundedCornerShape(8.dp),
            modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
        )
        Spacer(Modifier.height(4.dp))
        SettingSwitchRow(
            label = "Incluir o frete no preço limite por unidade",
            checked = purchase.includeShipping,
            onCheckedChange = { onUpdate(purchase.copy(includeShipping = it)) },
        )
    }
}

@Composable
private fun SaveSettingsButton(
    hasUnsavedChanges: Boolean,
    onSave: () -> Unit,
) {
    val colors = VigiaThemeColors.current
    Button(
        onClick = onSave,
        shape = RoundedCornerShape(8.dp),
        colors = ButtonDefaults.buttonColors(
            containerColor = if (hasUnsavedChanges) colors.accentFill else colors.ink,
            contentColor = Color.White,
        ),
        modifier = Modifier.fillMaxWidth().height(48.dp),
    ) {
        Text(
            text = if (hasUnsavedChanges) "Salvar alterações" else "Salvar configurações",
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun SettingSwitchRow(label: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit) {
    val colors = VigiaThemeColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = colors.secondary)
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@Composable
private fun DropdownSettingSelector(
    prefix: String,
    current: String,
    options: List<Pair<String, String>>,
    onSelect: (String) -> Unit,
) {
    val colors = VigiaThemeColors.current
    var expanded by remember { mutableStateOf(false) }
    val label = options.firstOrNull { it.first == current }?.second ?: current
    Box {
        OutlinedButton(
            onClick = { expanded = true },
            shape = RoundedCornerShape(8.dp),
            border = BorderStroke(1.dp, colors.line),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("$prefix: $label", color = colors.ink)
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEach { (value, text) ->
                DropdownMenuItem(
                    text = { Text(text) },
                    onClick = {
                        onSelect(value)
                        expanded = false
                    },
                )
            }
        }
    }
}
