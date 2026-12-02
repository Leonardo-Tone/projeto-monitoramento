package com.vigia.app.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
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
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.core.app.NotificationManagerCompat
import com.vigia.app.BuildConfig
import com.vigia.app.data.UpdateManifest
import com.vigia.app.data.VigiaSettings
import com.vigia.app.notifications.AlarmDispatcher
import com.vigia.app.notifications.AlarmPayload
import com.vigia.app.notifications.ExtremeAlarmService
import com.vigia.app.ui.theme.VigiaCard
import com.vigia.app.ui.theme.VigiaPill
import com.vigia.app.ui.theme.VigiaThemeColors
import kotlin.math.roundToInt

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

@Composable
fun SettingsScreen(
    state: VigiaUiState,
    modifier: Modifier = Modifier,
    onUpdateInterval: (Int) -> Unit,
    onSaveSettings: (VigiaSettings) -> Unit,
    onCheckApkUpdate: () -> Unit,
    onInstallApk: (UpdateManifest) -> Unit,
    onNotifyMessage: (String, Boolean) -> Unit,
    onLogout: () -> Unit,
) {
    val context = LocalContext.current
    val colors = VigiaThemeColors.current
    val alarmRunning by ExtremeAlarmService.isRunning.collectAsState()
    var draft by remember(state.settings) { mutableStateOf(state.settings) }
    var intervalSlider by remember(state.monitoring.intervalSeconds) {
        mutableFloatStateOf(state.monitoring.intervalSeconds.coerceIn(15, 120).toFloat())
    }
    var pendingTestLevel by remember { mutableStateOf<String?>(null) }

    val triggerTestNotification = { level: String ->
        val label = alarmLevels.firstOrNull { it.first == level }?.second ?: level
        val dispatched = AlarmDispatcher.dispatch(
            context,
            AlarmPayload(
                level = level,
                eventType = "TESTE",
                title = "Vigia · Teste ($label)",
                body = when (level) {
                    "normal" -> "Notificação simples — sai ao deslizar."
                    "persistent" -> "Notificação fixa — toque em Dispensar na barra para fechar."
                    "strong" -> "Alerta forte — vibração reforçada e destaque no topo."
                    else -> "Alarme extremo nível chamada (para automaticamente em 35s ou ao tocar em Silenciar)."
                },
                productName = "Produto de Exemplo",
            ),
        )
        if (dispatched) {
            if (level != "extreme") {
                onNotifyMessage("Notificação de teste ($label) enviada!", false)
            }
        } else {
            onNotifyMessage("Permita as notificações do Android primeiro.", true)
        }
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
            .background(colors.surface)
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text(
            text = "Configurações",
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            color = colors.ink,
        )

        // 1. Intervalo de monitoramento (15s a 2 min)
        VigiaCard(modifier = Modifier.fillMaxWidth()) {
            Text("Intervalo de monitoramento (Multi-PC)", fontWeight = FontWeight.SemiBold, color = colors.ink)
            Spacer(Modifier.height(4.dp))
            Text(
                text = "${intervalSlider.roundToInt()} segundos (mínimo 15 s · máximo 2 min)",
                style = MaterialTheme.typography.bodySmall,
                color = colors.secondary,
            )
            Slider(
                value = intervalSlider,
                onValueChange = { intervalSlider = it },
                valueRange = 15f..120f,
                steps = 20,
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

        // 2. Amazon: Disponibilidade e Pagamento
        VigiaCard(modifier = Modifier.fillMaxWidth()) {
            VigiaPill(text = "Amazon Brasil", backgroundColor = colors.raised, contentColor = colors.ink)
            Spacer(Modifier.height(10.dp))
            SettingSwitchRow(
                label = "Apenas vendido e entregue pela Amazon",
                checked = draft.amazon.onlyAmazon,
                onCheckedChange = { draft = draft.copy(amazon = draft.amazon.copy(onlyAmazon = it)) },
            )
            SettingSwitchRow(
                label = "Ativar compra automática Amazon",
                checked = draft.amazon.purchase.enabled,
                onCheckedChange = {
                    draft = draft.copy(amazon = draft.amazon.copy(purchase = draft.amazon.purchase.copy(enabled = it)))
                },
            )
            Spacer(Modifier.height(6.dp))
            PaymentMethodSelector(
                current = draft.amazon.purchase.paymentMethod,
                options = listOf("pix" to "Pix (manual)", "credit_card" to "Cartão salvo (à vista)"),
                onSelect = { method ->
                    draft = draft.copy(
                        amazon = draft.amazon.copy(
                            purchase = draft.amazon.purchase.copy(
                                paymentMethod = method,
                                cardLastFour = if (method == "pix") null else draft.amazon.purchase.cardLastFour,
                            ),
                        ),
                    )
                },
            )
            AnimatedVisibility(visible = draft.amazon.purchase.paymentMethod == "credit_card") {
                OutlinedTextField(
                    value = draft.amazon.purchase.cardLastFour.orEmpty(),
                    onValueChange = { v ->
                        draft = draft.copy(
                            amazon = draft.amazon.copy(
                                purchase = draft.amazon.purchase.copy(cardLastFour = v.filter(Char::isDigit).take(4)),
                            ),
                        )
                    },
                    label = { Text("4 últimos dígitos do cartão salvo") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                )
            }
            Spacer(Modifier.height(4.dp))
            SettingSwitchRow(
                label = "Exigir frete grátis (Amazon)",
                checked = draft.amazon.purchase.freeShippingOnly,
                onCheckedChange = {
                    draft = draft.copy(amazon = draft.amazon.copy(purchase = draft.amazon.purchase.copy(freeShippingOnly = it)))
                },
            )
        }

        // 3. Mercado Livre: Disponibilidade e Pagamento
        VigiaCard(modifier = Modifier.fillMaxWidth()) {
            VigiaPill(text = "Mercado Livre Brasil", backgroundColor = colors.warningWash, contentColor = colors.warning)
            Spacer(Modifier.height(10.dp))
            SettingSwitchRow(
                label = "Exigir reputação mínima do vendedor",
                checked = draft.ml.requireReputation,
                onCheckedChange = { draft = draft.copy(ml = draft.ml.copy(requireReputation = it)) },
            )
            SettingSwitchRow(
                label = "Exigir selo MercadoLíder",
                checked = draft.ml.requireLeader,
                onCheckedChange = { draft = draft.copy(ml = draft.ml.copy(requireLeader = it)) },
            )
            SettingSwitchRow(
                label = "Ativar compra automática Mercado Livre",
                checked = draft.ml.purchase.enabled,
                onCheckedChange = {
                    draft = draft.copy(ml = draft.ml.copy(purchase = draft.ml.purchase.copy(enabled = it)))
                },
            )
            Spacer(Modifier.height(6.dp))
            PaymentMethodSelector(
                current = draft.ml.purchase.paymentMethod,
                options = listOf(
                    "pix" to "Pix (manual)",
                    "credit_card" to "Cartão salvo (à vista)",
                    "pix_with_discount" to "Pix c/ desconto, senão cartão",
                ),
                onSelect = { method ->
                    draft = draft.copy(
                        ml = draft.ml.copy(
                            purchase = draft.ml.purchase.copy(
                                paymentMethod = method,
                                cardLastFour = if (method == "pix") null else draft.ml.purchase.cardLastFour,
                            ),
                        ),
                    )
                },
            )
            AnimatedVisibility(visible = draft.ml.purchase.paymentMethod != "pix") {
                OutlinedTextField(
                    value = draft.ml.purchase.cardLastFour.orEmpty(),
                    onValueChange = { v ->
                        draft = draft.copy(
                            ml = draft.ml.copy(
                                purchase = draft.ml.purchase.copy(cardLastFour = v.filter(Char::isDigit).take(4)),
                            ),
                        )
                    },
                    label = { Text("4 últimos dígitos do cartão salvo") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                )
            }
            Spacer(Modifier.height(4.dp))
            SettingSwitchRow(
                label = "Exigir frete grátis (Mercado Livre)",
                checked = draft.ml.purchase.freeShippingOnly,
                onCheckedChange = {
                    draft = draft.copy(ml = draft.ml.copy(purchase = draft.ml.purchase.copy(freeShippingOnly = it)))
                },
            )
        }

        // 4. Níveis de Alarme + Testador individual dos 4 níveis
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
                text = "Toque em qualquer nível abaixo para validar som, vibração e comportamento no seu celular.",
                style = MaterialTheme.typography.bodySmall,
                color = colors.muted,
            )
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

        Button(
            onClick = { onSaveSettings(draft) },
            shape = RoundedCornerShape(8.dp),
            colors = ButtonDefaults.buttonColors(containerColor = colors.accentFill, contentColor = Color.White),
            modifier = Modifier.fillMaxWidth().height(48.dp),
        ) {
            Text("Salvar configurações", fontWeight = FontWeight.SemiBold)
        }

        // 5. Atualização de APK e Conta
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
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, colors.line),
                ) { Text("Buscar atualização", color = colors.ink) }
                TextButton(onClick = onLogout) { Text("Sair da conta", color = colors.error) }
            }
            AnimatedVisibility(visible = state.availableUpdate != null) {
                state.availableUpdate?.let { manifest ->
                    Button(
                        onClick = { onInstallApk(manifest) },
                        shape = RoundedCornerShape(8.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = colors.green, contentColor = Color.White),
                        modifier = Modifier.padding(top = 8.dp),
                    ) {
                        Text("Baixar e instalar v${manifest.version}")
                    }
                }
            }
        }
        Spacer(Modifier.height(12.dp))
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
private fun PaymentMethodSelector(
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
            Text("Pagamento: $label", color = colors.ink)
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
