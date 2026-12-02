package com.vigia.app.ui

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.vigia.app.BuildConfig
import com.vigia.app.data.UpdateManifest
import com.vigia.app.data.VigiaSettings
import com.vigia.app.notifications.AlarmDispatcher
import com.vigia.app.notifications.AlarmPayload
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
    onLogout: () -> Unit,
) {
    val context = LocalContext.current
    var draft by remember(state.settings) { mutableStateOf(state.settings) }
    var intervalSlider by remember(state.monitoring.intervalSeconds) {
        mutableFloatStateOf(state.monitoring.intervalSeconds.coerceIn(15, 120).toFloat())
    }

    val notifPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { }

    Column(
        modifier = modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Text("Configurações", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)

        // 1. Intervalo de monitoramento (15s a 2 min)
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Intervalo de monitoramento (Multi-PC)", fontWeight = FontWeight.SemiBold)
                Text(
                    text = "${intervalSlider.roundToInt()} segundos (mínimo 15 s · máximo 2 min)",
                    style = MaterialTheme.typography.bodySmall,
                )
                Slider(
                    value = intervalSlider,
                    onValueChange = { intervalSlider = it },
                    valueRange = 15f..120f,
                    steps = 20,
                )
                OutlinedButton(onClick = { onUpdateInterval(intervalSlider.roundToInt()) }) {
                    Text("Aplicar intervalo")
                }
            }
        }

        // 2. Amazon: Disponibilidade e Pagamento
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Amazon Brasil", fontWeight = FontWeight.SemiBold)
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
                if (draft.amazon.purchase.paymentMethod == "credit_card") {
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
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                SettingSwitchRow(
                    label = "Exigir frete grátis (Amazon)",
                    checked = draft.amazon.purchase.freeShippingOnly,
                    onCheckedChange = {
                        draft = draft.copy(amazon = draft.amazon.copy(purchase = draft.amazon.purchase.copy(freeShippingOnly = it)))
                    },
                )
            }
        }

        // 3. Mercado Livre: Disponibilidade e Pagamento
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Mercado Livre Brasil", fontWeight = FontWeight.SemiBold)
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
                if (draft.ml.purchase.paymentMethod != "pix") {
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
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                SettingSwitchRow(
                    label = "Exigir frete grátis (Mercado Livre)",
                    checked = draft.ml.purchase.freeShippingOnly,
                    onCheckedChange = {
                        draft = draft.copy(ml = draft.ml.copy(purchase = draft.ml.purchase.copy(freeShippingOnly = it)))
                    },
                )
            }
        }

        // 4. Níveis de Alarme (4 níveis por evento + teste do Alarme Extremo)
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Níveis de Notificação e Alarme", fontWeight = FontWeight.SemiBold)
                alarmEvents.forEach { (eventKey, eventLabel) ->
                    var expanded by remember { mutableStateOf(false) }
                    val current = draft.notifications.levels[eventKey] ?: "normal"
                    val currentLabel = alarmLevels.firstOrNull { it.first == current }?.second ?: current
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(eventLabel, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                        Box {
                            TextButton(onClick = { expanded = true }) { Text(currentLabel) }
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
                HorizontalDivider()
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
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
                        modifier = Modifier.weight(1f),
                    ) { Text("Permissões") }

                    OutlinedButton(
                        onClick = {
                            AlarmDispatcher.dispatch(
                                context,
                                AlarmPayload(
                                    level = "extreme",
                                    eventType = "TESTE",
                                    title = "Vigia · Teste de Alarme Extremo",
                                    body = "Este é o alerta nível chamada para ofertas críticas e PIX.",
                                    productName = "Produto de Exemplo",
                                ),
                            )
                        },
                        modifier = Modifier.weight(1f),
                    ) { Text("Testar Alarme") }
                }
            }
        }

        Button(
            onClick = { onSaveSettings(draft) },
            modifier = Modifier.fillMaxWidth().height(50.dp),
        ) {
            Text("Salvar configurações na VPS")
        }

        // 5. Atualização de APK e Conta
        Card(modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Aplicativo & Conta", fontWeight = FontWeight.SemiBold)
                Text(
                    text = "Versão ${BuildConfig.VERSION_NAME} · ${state.user?.email.orEmpty()}",
                    style = MaterialTheme.typography.bodySmall,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = onCheckApkUpdate) { Text("Buscar atualização APK") }
                    TextButton(onClick = onLogout) { Text("Sair da conta") }
                }
                state.availableUpdate?.let { manifest ->
                    Button(onClick = { onInstallApk(manifest) }) {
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
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@Composable
private fun PaymentMethodSelector(
    current: String,
    options: List<Pair<String, String>>,
    onSelect: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val label = options.firstOrNull { it.first == current }?.second ?: current
    Box {
        OutlinedButton(onClick = { expanded = true }, modifier = Modifier.fillMaxWidth()) {
            Text("Pagamento: $label")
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
