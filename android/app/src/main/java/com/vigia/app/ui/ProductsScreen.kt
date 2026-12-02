package com.vigia.app.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.vigia.app.data.ProductItem
import com.vigia.app.data.RuntimeProductState
import com.vigia.app.data.StoreDetector
import java.util.Locale

private val notificationLevelOptions = listOf(
    "inherit" to "Herdar padrão do evento",
    "normal" to "Normal",
    "persistent" to "Persistente",
    "strong" to "Forte",
    "extreme" to "Extremo (chamada)",
)

@Composable
fun ProductsScreen(
    state: VigiaUiState,
    modifier: Modifier = Modifier,
    onToggleMonitoring: () -> Unit,
    onRefresh: () -> Unit,
    onSaveProduct: (
        existingId: String?,
        url: String,
        name: String,
        target: Double?,
        quantity: Int,
        alert: Boolean,
        auto: Boolean,
        expectedSellerId: String?,
        notificationLevel: String,
    ) -> Unit,
    onRemoveProduct: (String) -> Unit,
    onConsumeShareUrl: () -> Unit,
) {
    var search by remember { mutableStateOf("") }
    var editingProduct by remember { mutableStateOf<ProductItem?>(null) }
    var showProductDialog by remember { mutableStateOf(false) }
    var prefillUrl by remember { mutableStateOf<String?>(null) }
    var productToDelete by remember { mutableStateOf<ProductItem?>(null) }

    // Share Intent vindo do app da Amazon / Mercado Livre
    LaunchedEffect(state.incomingShareUrl) {
        val shared = state.incomingShareUrl
        if (!shared.isNullOrBlank()) {
            editingProduct = null
            prefillUrl = shared
            showProductDialog = true
            onConsumeShareUrl()
        }
    }

    val filteredProducts = remember(state.products, search) {
        val q = search.trim().lowercase()
        if (q.isEmpty()) state.products
        else state.products.filter {
            it.name.lowercase().contains(q) ||
                it.title.orEmpty().lowercase().contains(q) ||
                it.url.lowercase().contains(q)
        }
    }

    Box(modifier = modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
            // Card de controle remoto de monitoramento + amostragem efetiva multi-PC
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(
                    containerColor = if (state.monitoring.running) {
                        MaterialTheme.colorScheme.primaryContainer
                    } else {
                        MaterialTheme.colorScheme.surfaceVariant
                    },
                ),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (state.monitoring.running) "Monitoramento ativo" else "Monitoramento pausado",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                        val activePcs = state.monitoring.activePcCount
                        val effSec = (state.monitoring.effectiveIntervalMs / 1000L).coerceAtLeast(1L)
                        Text(
                            text = if (activePcs > 1) {
                                "$activePcs PCs online · ~${effSec}s efetivos (${state.monitoring.intervalSeconds}s/PC)"
                            } else {
                                "$activePcs PC online · intervalo ${state.monitoring.intervalSeconds}s"
                            },
                            style = MaterialTheme.typography.bodySmall,
                        )
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onRefresh) {
                            Icon(Icons.Default.Refresh, contentDescription = "Atualizar")
                        }
                        Button(
                            onClick = onToggleMonitoring,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = if (state.monitoring.running) {
                                    MaterialTheme.colorScheme.error
                                } else {
                                    MaterialTheme.colorScheme.primary
                                },
                            ),
                        ) {
                            Icon(
                                imageVector = if (state.monitoring.running) Icons.Default.Pause else Icons.Default.PlayArrow,
                                contentDescription = null,
                            )
                            Text(if (state.monitoring.running) "Pausar" else "Iniciar")
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))
            OutlinedTextField(
                value = search,
                onValueChange = { search = it },
                placeholder = { Text("Buscar produto…") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))

            if (filteredProducts.isEmpty()) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = "Nenhum produto cadastrado. Toque em + ou compartilhe um link da Amazon/Mercado Livre.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            } else {
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    items(filteredProducts, key = { it.id }) { product ->
                        ProductCard(
                            product = product,
                            runtime = state.runtimeByProductId[product.id],
                            onEdit = {
                                editingProduct = product
                                prefillUrl = null
                                showProductDialog = true
                            },
                            onDelete = { productToDelete = product },
                        )
                    }
                    item { Spacer(Modifier.height(72.dp)) }
                }
            }
        }

        FloatingActionButton(
            onClick = {
                editingProduct = null
                prefillUrl = null
                showProductDialog = true
            },
            modifier = Modifier.align(Alignment.BottomEnd).padding(20.dp),
        ) {
            Icon(Icons.Default.Add, contentDescription = "Adicionar produto")
        }
    }

    if (showProductDialog) {
        ProductEditorDialog(
            existing = editingProduct,
            prefillUrl = prefillUrl,
            onDismiss = { showProductDialog = false },
            onConfirm = { url, name, target, quantity, alert, auto, sellerId, notifLevel ->
                showProductDialog = false
                onSaveProduct(editingProduct?.id, url, name, target, quantity, alert, auto, sellerId, notifLevel)
            },
        )
    }

    productToDelete?.let { target ->
        AlertDialog(
            onDismissRequest = { productToDelete = null },
            title = { Text("Remover produto?") },
            text = { Text("Deseja remover \"${target.name.ifBlank { target.title ?: target.url }}\" do monitoramento?") },
            confirmButton = {
                Button(
                    onClick = {
                        onRemoveProduct(target.id)
                        productToDelete = null
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error),
                ) { Text("Remover") }
            },
            dismissButton = {
                TextButton(onClick = { productToDelete = null }) { Text("Cancelar") }
            },
        )
    }
}

@Composable
private fun ProductCard(
    product: ProductItem,
    runtime: RuntimeProductState?,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    Card(modifier = Modifier.fillMaxWidth()) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = product.name.ifBlank { product.title ?: product.url },
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = if (product.store == "amazon") "Amazon Brasil" else "Mercado Livre",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
                Row {
                    IconButton(onClick = onEdit) {
                        Icon(Icons.Default.Edit, contentDescription = "Editar")
                    }
                    IconButton(onClick = onDelete) {
                        Icon(Icons.Default.Delete, contentDescription = "Remover")
                    }
                }
            }
            Spacer(Modifier.height(6.dp))
            val priceText = runtime?.price?.let { String.format(Locale("pt", "BR"), "R$ %.2f", it) } ?: "Sem leitura"
            val targetText = product.target?.let { String.format(Locale("pt", "BR"), "Alvo: R$ %.2f", it) } ?: "Sem alvo"
            val availText = when (runtime?.available) {
                true -> if (runtime.eligible == false) "Inelegível" else "Disponível"
                false -> "Indisponível"
                null -> "Aguardando PC"
            }
            Text(
                text = "$priceText · $availText · $targetText",
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
            )
            if (!runtime?.seller.isNullOrBlank()) {
                Text(
                    text = "Vendedor: ${runtime?.seller} · Qtd: ${product.quantity}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            val flags = buildList {
                if (product.alert) add("Alerta ativo")
                if (product.auto) add("Compra automática")
                if (product.notificationLevel != "inherit") add("Alarme: ${product.notificationLevel}")
            }.joinToString(" · ")
            if (flags.isNotEmpty()) {
                Text(
                    text = flags,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.secondary,
                )
            }
            if (!runtime?.error.isNullOrBlank()) {
                Spacer(Modifier.height(4.dp))
                Text(
                    text = "Erro: ${runtime?.error}",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }
    }
}

@Composable
private fun ProductEditorDialog(
    existing: ProductItem?,
    prefillUrl: String?,
    onDismiss: () -> Unit,
    onConfirm: (
        url: String,
        name: String,
        target: Double?,
        quantity: Int,
        alert: Boolean,
        auto: Boolean,
        expectedSellerId: String?,
        notificationLevel: String,
    ) -> Unit,
) {
    var url by remember { mutableStateOf(existing?.url ?: prefillUrl.orEmpty()) }
    var name by remember { mutableStateOf(existing?.name.orEmpty()) }
    var targetStr by remember { mutableStateOf(existing?.target?.toString().orEmpty()) }
    var qtyStr by remember { mutableStateOf((existing?.quantity ?: 1).toString()) }
    var alert by remember { mutableStateOf(existing?.alert ?: true) }
    var auto by remember { mutableStateOf(existing?.auto ?: false) }
    var sellerId by remember { mutableStateOf(existing?.expectedSellerId.orEmpty()) }
    var notifLevel by remember { mutableStateOf(existing?.notificationLevel ?: "inherit") }
    var levelMenuExpanded by remember { mutableStateOf(false) }

    val detectedStore = remember(url) { StoreDetector.detectStoreFromUrl(url) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(if (existing == null) "Adicionar produto" else "Editar produto") },
        text = {
            Column(
                modifier = Modifier.verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = url,
                    onValueChange = { url = it },
                    label = { Text("Link da Amazon ou Mercado Livre") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(
                    text = when (detectedStore) {
                        "amazon" -> "Loja detectada: Amazon Brasil"
                        "ml" -> "Loja detectada: Mercado Livre Brasil"
                        else -> "Cole um link HTTPS válido da Amazon ou Mercado Livre"
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = if (detectedStore != null) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
                )
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("Nome (opcional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = targetStr,
                    onValueChange = { targetStr = it },
                    label = { Text("Preço limite R$ (opcional)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = qtyStr,
                    onValueChange = { qtyStr = it },
                    label = { Text("Quantidade (1–100)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (detectedStore == "ml") {
                    OutlinedTextField(
                        value = sellerId,
                        onValueChange = { sellerId = it },
                        label = { Text("ID do vendedor esperado (ML, opcional)") },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Alertas ativados")
                    Switch(checked = alert, onCheckedChange = { alert = it })
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Compra automática")
                    Switch(checked = auto, onCheckedChange = { auto = it })
                }
                Box {
                    val label = notificationLevelOptions.firstOrNull { it.first == notifLevel }?.second ?: notifLevel
                    OutlinedButton(onClick = { levelMenuExpanded = true }, modifier = Modifier.fillMaxWidth()) {
                        Text("Alarme do produto: $label")
                    }
                    DropdownMenu(expanded = levelMenuExpanded, onDismissRequest = { levelMenuExpanded = false }) {
                        notificationLevelOptions.forEach { (value, text) ->
                            DropdownMenuItem(
                                text = { Text(text) },
                                onClick = {
                                    notifLevel = value
                                    levelMenuExpanded = false
                                },
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                enabled = detectedStore != null,
                onClick = {
                    val parsedTarget = targetStr.replace(',', '.').trim().toDoubleOrNull()
                    val parsedQty = qtyStr.trim().toIntOrNull() ?: 1
                    onConfirm(url, name, parsedTarget, parsedQty, alert, auto, sellerId, notifLevel)
                },
            ) { Text("Salvar") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancelar") }
        },
    )
}
