package com.vigia.app.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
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
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vigia.app.data.ProductItem
import com.vigia.app.data.RuntimeProductState
import com.vigia.app.data.StoreDetector
import com.vigia.app.ui.components.ProductThumbnail
import com.vigia.app.ui.theme.VigiaCard
import com.vigia.app.ui.theme.VigiaPill
import com.vigia.app.ui.theme.VigiaThemeColors
import java.util.Locale

private val ptBrLocale = Locale("pt", "BR")
private val storeTabOrder = mapOf("all" to 0, "amazon" to 1, "ml" to 2)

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
    val colors = VigiaThemeColors.current
    var search by remember { mutableStateOf("") }
    var storeFilter by remember { mutableStateOf("all") }
    var editingProduct by remember { mutableStateOf<ProductItem?>(null) }
    var showProductDialog by remember { mutableStateOf(false) }
    var prefillUrl by remember { mutableStateOf<String?>(null) }
    var productToDelete by remember { mutableStateOf<ProductItem?>(null) }

    LaunchedEffect(state.incomingShareUrl) {
        val shared = state.incomingShareUrl
        if (!shared.isNullOrBlank()) {
            editingProduct = null
            prefillUrl = shared
            showProductDialog = true
            onConsumeShareUrl()
        }
    }

    val filteredProducts by remember(state.products, search, storeFilter) {
        derivedStateOf {
            val q = search.trim().lowercase()
            state.products.filter { item ->
                val storeOk = storeFilter == "all" || item.store == storeFilter
                val searchOk = q.isEmpty() ||
                    item.name.lowercase().contains(q) ||
                    item.title.orEmpty().lowercase().contains(q) ||
                    item.url.lowercase().contains(q)
                storeOk && searchOk
            }
        }
    }

    val bannerBg by animateColorAsState(
        targetValue = if (state.monitoring.running) colors.greenWash else colors.paper,
        animationSpec = tween(220),
        label = "banner_bg",
    )
    val bannerBorder by animateColorAsState(
        targetValue = if (state.monitoring.running) colors.green.copy(alpha = 0.35f) else colors.line,
        animationSpec = tween(220),
        label = "banner_border",
    )

    val onEditProduct = remember {
        { product: ProductItem ->
            editingProduct = product
            prefillUrl = null
            showProductDialog = true
        }
    }
    val onDeleteProduct = remember {
        { product: ProductItem ->
            productToDelete = product
        }
    }

    Box(modifier = modifier.fillMaxSize().background(colors.surface)) {
        Column(modifier = Modifier.fillMaxSize().padding(16.dp)) {
            VigiaCard(
                modifier = Modifier.fillMaxWidth(),
                containerColor = bannerBg,
                borderColor = bannerBorder,
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            MonitoringStatusDot(
                                running = state.monitoring.running,
                                activeColor = colors.green,
                                idleColor = colors.muted,
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = if (state.monitoring.running) "Monitoramento ativo" else "Monitoramento pausado",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                                color = if (state.monitoring.running) colors.green else colors.ink,
                            )
                        }
                        Spacer(Modifier.height(4.dp))
                        val activePcs = state.monitoring.activePcCount
                        val effSec = (state.monitoring.effectiveIntervalMs / 1000L).coerceAtLeast(1L)
                        Text(
                            text = if (activePcs > 1) {
                                "$activePcs PCs online · ~${effSec}s efetivos (${state.monitoring.intervalSeconds}s/PC)"
                            } else {
                                "$activePcs PC online · intervalo ${state.monitoring.intervalSeconds}s"
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.secondary,
                        )
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconButton(onClick = onRefresh) {
                            Icon(Icons.Default.Refresh, contentDescription = "Atualizar", tint = colors.secondary)
                        }
                        Button(
                            onClick = onToggleMonitoring,
                            shape = RoundedCornerShape(8.dp),
                            colors = ButtonDefaults.buttonColors(
                                containerColor = if (state.monitoring.running) colors.error else colors.accentFill,
                                contentColor = Color.White,
                            ),
                        ) {
                            Icon(
                                imageVector = if (state.monitoring.running) Icons.Default.Pause else Icons.Default.PlayArrow,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(Modifier.width(4.dp))
                            Text(if (state.monitoring.running) "Pausar" else "Iniciar")
                        }
                    }
                }
            }

            Spacer(Modifier.height(12.dp))

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val chipColors = FilterChipDefaults.filterChipColors(
                    selectedContainerColor = colors.ink,
                    selectedLabelColor = colors.paper,
                    containerColor = colors.paper,
                    labelColor = colors.secondary,
                )
                FilterChip(
                    selected = storeFilter == "all",
                    onClick = { storeFilter = "all" },
                    label = { Text("Todas (${state.products.size})") },
                    colors = chipColors,
                    border = FilterChipDefaults.filterChipBorder(
                        enabled = true,
                        selected = storeFilter == "all",
                        borderColor = colors.line,
                    ),
                )
                FilterChip(
                    selected = storeFilter == "amazon",
                    onClick = { storeFilter = "amazon" },
                    label = { Text("Amazon") },
                    colors = chipColors,
                    border = FilterChipDefaults.filterChipBorder(
                        enabled = true,
                        selected = storeFilter == "amazon",
                        borderColor = colors.line,
                    ),
                )
                FilterChip(
                    selected = storeFilter == "ml",
                    onClick = { storeFilter = "ml" },
                    label = { Text("Mercado Livre") },
                    colors = chipColors,
                    border = FilterChipDefaults.filterChipBorder(
                        enabled = true,
                        selected = storeFilter == "ml",
                        borderColor = colors.line,
                    ),
                )
            }

            Spacer(Modifier.height(8.dp))
            OutlinedTextField(
                value = search,
                onValueChange = { search = it },
                placeholder = { Text("Buscar produto…", color = colors.muted) },
                singleLine = true,
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(12.dp))

            AnimatedContent(
                targetState = storeFilter,
                transitionSpec = {
                    val forward = (storeTabOrder[targetState] ?: 0) >= (storeTabOrder[initialState] ?: 0)
                    val inAnim = fadeIn(tween(180)) + slideInHorizontally(tween(200)) { if (forward) it / 8 else -it / 8 }
                    val outAnim = fadeOut(tween(120)) + slideOutHorizontally(tween(140)) { if (forward) -it / 10 else it / 10 }
                    inAnim togetherWith outAnim
                },
                label = "store_filter_transition",
                modifier = Modifier.fillMaxSize(),
            ) { currentFilter ->
                val listForTab = remember(filteredProducts, currentFilter) {
                    if (currentFilter == "all") filteredProducts
                    else filteredProducts.filter { it.store == currentFilter }
                }
                if (listForTab.isEmpty()) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        VigiaCard(modifier = Modifier.fillMaxWidth()) {
                            Text(
                                text = "Nenhum produto no radar",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.ink,
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = "Toque no botão + para cadastrar ou use Compartilhar no app da Amazon / Mercado Livre.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.muted,
                            )
                        }
                    }
                } else {
                    LazyColumn(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        items(
                            items = listForTab,
                            key = { it.id },
                            contentType = { "product_card" },
                        ) { product ->
                            ProductCard(
                                product = product,
                                runtime = state.runtimeByProductId[product.id],
                                onEdit = onEditProduct,
                                onDelete = onDeleteProduct,
                            )
                        }
                        item(key = "bottom_spacer", contentType = "spacer") { Spacer(Modifier.height(76.dp)) }
                    }
                }
            }
        }

        FloatingActionButton(
            onClick = {
                editingProduct = null
                prefillUrl = null
                showProductDialog = true
            },
            containerColor = colors.accentFill,
            contentColor = Color.White,
            shape = RoundedCornerShape(12.dp),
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
            containerColor = colors.paper,
            title = { Text("Remover do radar?", color = colors.ink) },
            text = {
                Text(
                    "Deseja remover \"${target.name.ifBlank { target.title ?: target.url }}\" do monitoramento?",
                    color = colors.secondary,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        onRemoveProduct(target.id)
                        productToDelete = null
                    },
                    shape = RoundedCornerShape(8.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.error, contentColor = Color.White),
                ) { Text("Remover") }
            },
            dismissButton = {
                TextButton(onClick = { productToDelete = null }) { Text("Cancelar", color = colors.muted) }
            },
        )
    }
}

@Composable
private fun MonitoringStatusDot(
    running: Boolean,
    activeColor: Color,
    idleColor: Color,
) {
    if (!running) {
        Box(
            modifier = Modifier
                .size(9.dp)
                .clip(CircleShape)
                .background(idleColor),
        )
        return
    }
    val pulseTransition = rememberInfiniteTransition(label = "pulse_dot")
    val dotAlpha = pulseTransition.animateFloat(
        initialValue = 1f,
        targetValue = 0.35f,
        animationSpec = infiniteRepeatable(tween(900), RepeatMode.Reverse),
        label = "dot_alpha",
    )
    Box(
        modifier = Modifier
            .size(9.dp)
            .graphicsLayer { alpha = dotAlpha.value }
            .clip(CircleShape)
            .background(activeColor),
    )
}

@Composable
private fun ProductCard(
    product: ProductItem,
    runtime: RuntimeProductState?,
    modifier: Modifier = Modifier,
    onEdit: (ProductItem) -> Unit,
    onDelete: (ProductItem) -> Unit,
) {
    val colors = VigiaThemeColors.current
    val isAmazon = product.store == "amazon"
    val resolvedImageUrl = runtime?.imageUrl ?: product.imageUrl
    val resolvedTitle = product.name.ifBlank { runtime?.title ?: product.title ?: product.url }

    val (availText, availBg, availFg) = when (runtime?.available) {
        true -> if (runtime.eligible == false) {
            Triple("Inelegível", colors.warningWash, colors.warning)
        } else {
            Triple("Disponível", colors.greenWash, colors.green)
        }
        false -> Triple("Indisponível", colors.raised, colors.muted)
        null -> Triple("Aguardando PC", colors.raised, colors.muted)
    }

    val priceText = remember(runtime?.price) {
        runtime?.price?.let { String.format(ptBrLocale, "R$ %.2f", it) } ?: "Sem leitura"
    }
    val subtitleText = remember(product.target, product.quantity, runtime?.seller) {
        val targetText = product.target?.let { String.format(ptBrLocale, "Alvo: R$ %.2f", it) } ?: "Sem alvo"
        val sellerText = runtime?.seller?.takeIf { it.isNotBlank() }?.let { " · $it" }.orEmpty()
        "$targetText · Qtd: ${product.quantity}$sellerText"
    }

    VigiaCard(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.Top,
        ) {
            Row(modifier = Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                ProductThumbnail(
                    imageUrl = resolvedImageUrl,
                    store = product.store,
                    size = 52.dp,
                )
                Spacer(Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = resolvedTitle,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.ink,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = if (isAmazon) "Amazon Brasil" else "Mercado Livre",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.muted,
                    )
                }
            }
            Row {
                IconButton(onClick = { onEdit(product) }, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Default.Edit, contentDescription = "Editar", tint = colors.secondary, modifier = Modifier.size(18.dp))
                }
                IconButton(onClick = { onDelete(product) }, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Default.Delete, contentDescription = "Remover", tint = colors.muted, modifier = Modifier.size(18.dp))
                }
            }
        }

        Spacer(Modifier.height(10.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = priceText,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                color = colors.ink,
            )
            VigiaPill(text = availText, backgroundColor = availBg, contentColor = availFg)
        }

        Spacer(Modifier.height(6.dp))
        Text(
            text = subtitleText,
            style = MaterialTheme.typography.bodySmall,
            color = colors.secondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )

        val flags = buildList {
            if (product.alert) add("Alerta")
            if (product.auto) add("Compra auto")
            if (product.notificationLevel != "inherit") add("Alarme: ${product.notificationLevel}")
        }
        if (flags.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                flags.forEach { flag ->
                    VigiaPill(text = flag, backgroundColor = colors.accentWash, contentColor = colors.accent)
                }
            }
        }

        if (!runtime?.error.isNullOrBlank()) {
            Spacer(Modifier.height(6.dp))
            Text(
                text = "Erro: ${runtime?.error}",
                style = MaterialTheme.typography.bodySmall,
                color = colors.error,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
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
    val colors = VigiaThemeColors.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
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

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.paper,
        shape = RoundedCornerShape(topStart = 18.dp, topEnd = 18.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = if (existing == null) "Adicionar produto" else "Editar produto",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = colors.ink,
            )
            OutlinedTextField(
                value = url,
                onValueChange = { url = it },
                label = { Text("Link da Amazon ou Mercado Livre") },
                singleLine = true,
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth(),
            )
            VigiaPill(
                text = when (detectedStore) {
                    "amazon" -> "Loja detectada: Amazon Brasil"
                    "ml" -> "Loja detectada: Mercado Livre Brasil"
                    else -> "Cole um link HTTPS da Amazon ou Mercado Livre"
                },
                backgroundColor = if (detectedStore != null) colors.greenWash else colors.warningWash,
                contentColor = if (detectedStore != null) colors.green else colors.warning,
            )
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                label = { Text("Nome (opcional)") },
                singleLine = true,
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = targetStr,
                onValueChange = { targetStr = it },
                label = { Text("Preço limite R$ (opcional)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                singleLine = true,
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = qtyStr,
                onValueChange = { qtyStr = it },
                label = { Text("Quantidade (1–100)") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                singleLine = true,
                shape = RoundedCornerShape(8.dp),
                modifier = Modifier.fillMaxWidth(),
            )
            if (detectedStore == "ml") {
                OutlinedTextField(
                    value = sellerId,
                    onValueChange = { sellerId = it },
                    label = { Text("ID do vendedor esperado (ML, opcional)") },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    singleLine = true,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Alertas ativados", color = colors.ink)
                Switch(checked = alert, onCheckedChange = { alert = it })
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Compra automática", color = colors.ink)
                Switch(checked = auto, onCheckedChange = { auto = it })
            }
            Box {
                val label = notificationLevelOptions.firstOrNull { it.first == notifLevel }?.second ?: notifLevel
                OutlinedButton(
                    onClick = { levelMenuExpanded = true },
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, colors.line),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("Alarme do produto: $label", color = colors.ink)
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
            Spacer(Modifier.height(6.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedButton(
                    onClick = onDismiss,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, colors.line),
                    modifier = Modifier.weight(1f).height(46.dp),
                ) { Text("Cancelar", color = colors.muted) }
                Button(
                    enabled = detectedStore != null,
                    shape = RoundedCornerShape(8.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accentFill, contentColor = Color.White),
                    onClick = {
                        val parsedTarget = targetStr.replace(',', '.').trim().toDoubleOrNull()
                        val parsedQty = qtyStr.trim().toIntOrNull() ?: 1
                        onConfirm(url, name, parsedTarget, parsedQty, alert, auto, sellerId, notifLevel)
                    },
                    modifier = Modifier.weight(1f).height(46.dp),
                ) { Text("Salvar", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}
