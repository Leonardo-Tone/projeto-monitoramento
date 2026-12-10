package com.vigia.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Pause
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.ui.platform.LocalContext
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

private val notificationLevelOptions = listOf(
    "inherit" to "Herdar padrão do evento",
    "normal" to "Normal",
    "persistent" to "Persistente",
    "strong" to "Forte",
    "extreme" to "Extremo (chamada)",
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProductsScreen(
    state: VigiaUiState,
    modifier: Modifier = Modifier,
    onToggleMonitoring: () -> Unit,
    onRefresh: () -> Unit,
    onOpenGlobalHistory: () -> Unit,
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
        priority: Boolean,
    ) -> Unit,
    onRemoveProduct: (String) -> Unit,
    onConsumeShareUrl: () -> Unit,
) {
    val colors = VigiaThemeColors.current
    var search by remember { mutableStateOf("") }
    var storeFilter by remember { mutableStateOf("all") }
    var availableOnly by remember { mutableStateOf(false) }

    var selectedProductForDetail by remember { mutableStateOf<ProductItem?>(null) }
    var historyForProduct by remember { mutableStateOf<ProductItem?>(null) }
    var showComputersSheet by remember { mutableStateOf(false) }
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

    val filteredProducts by remember(state.products, state.runtimeByProductId, search, storeFilter, availableOnly) {
        derivedStateOf {
            val q = search.trim().lowercase()
            state.products.filter { item ->
                val rt = state.runtimeByProductId[item.id]
                if (availableOnly) {
                    val isEligibleAvailable = rt?.available == true && rt.error.isNullOrBlank() && rt.eligible != false
                    if (!isEligibleAvailable) return@filter false
                }
                val storeOk = storeFilter == "all" || item.store == storeFilter
                val searchOk = q.isEmpty() ||
                    item.name.lowercase().contains(q) ||
                    item.title.orEmpty().lowercase().contains(q) ||
                    rt?.title.orEmpty().lowercase().contains(q) ||
                    rt?.seller.orEmpty().lowercase().contains(q) ||
                    item.url.lowercase().contains(q)
                storeOk && searchOk
            }
        }
    }

    val storeLastCycleAt = remember(state.pcs) {
        val map = mutableMapOf<String, String>()
        for (pc in state.pcs) {
            for ((store, ts) in pc.lastCycleAt) {
                if (ts.isNotBlank()) {
                    val cur = map[store]
                    if (cur == null || ts > cur) map[store] = ts
                }
            }
        }
        map
    }

    val bannerBg by animateColorAsState(
        targetValue = when {
            state.isOffline -> colors.warningWash
            state.monitoring.running -> colors.greenWash
            else -> colors.paper
        },
        animationSpec = tween(220),
        label = "banner_bg",
    )
    val bannerBorder by animateColorAsState(
        targetValue = when {
            state.isOffline -> colors.warning.copy(alpha = 0.45f)
            state.monitoring.running -> colors.green.copy(alpha = 0.35f)
            else -> colors.line
        },
        animationSpec = tween(220),
        label = "banner_border",
    )

    val onCardClick = remember {
        { product: ProductItem ->
            selectedProductForDetail = product
        }
    }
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
        LazyColumn(
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 88.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.fillMaxSize(),
        ) {
            item(key = "header_controls", contentType = "header") {
                Column {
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
                                        running = !state.isOffline && state.monitoring.running,
                                        activeColor = colors.green,
                                        idleColor = if (state.isOffline) colors.warning else colors.muted,
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        text = when {
                                            state.isOffline -> "Sem conexão"
                                            state.monitoring.running -> "Monitoramento ativo"
                                            else -> "Monitoramento pausado"
                                        },
                                        style = MaterialTheme.typography.titleMedium,
                                        fontWeight = FontWeight.Bold,
                                        color = when {
                                            state.isOffline -> colors.warning
                                            state.monitoring.running -> colors.green
                                            else -> colors.ink
                                        },
                                    )
                                }
                                Spacer(Modifier.height(4.dp))
                                val activePcs = maxOf(state.monitoring.activePcCount, state.pcs.count { it.online })
                                val effSec = (state.monitoring.effectiveIntervalMs / 1000L).coerceAtLeast(1L)
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable {
                                            if (state.isOffline) onRefresh() else showComputersSheet = true
                                        }
                                        .padding(vertical = 2.dp),
                                ) {
                                    Icon(
                                        imageVector = if (state.isOffline) Icons.Default.WifiOff else Icons.Default.Computer,
                                        contentDescription = if (state.isOffline) "Sem conexão" else "Ver computadores",
                                        tint = if (state.isOffline || activePcs <= 0) colors.warning else colors.secondary,
                                        modifier = Modifier.size(14.dp),
                                    )
                                    Spacer(Modifier.width(5.dp))
                                    Text(
                                        text = when {
                                            state.isOffline ->
                                                "${state.offlineReason ?: "Celular sem acesso à internet"} · toque para tentar"
                                            activePcs <= 0 && state.monitoring.running ->
                                                "Nenhum PC online · toque para ver"
                                            activePcs <= 0 ->
                                                "Nenhum PC online · abra no PC"
                                            activePcs > 1 ->
                                                "$activePcs PCs online · ~${effSec}s (${state.monitoring.intervalSeconds}s/PC)"
                                            else ->
                                                "$activePcs PC online · ${state.monitoring.intervalSeconds}s"
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (state.isOffline || activePcs <= 0) colors.warning else colors.secondary,
                                    )
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                val canToggle = !state.isOffline && (state.monitoring.running || maxOf(state.monitoring.activePcCount, state.pcs.count { it.online }) > 0)
                                val refreshRotation = if (state.refreshing) {
                                    val spin = rememberInfiniteTransition(label = "refresh_spin")
                                    spin.animateFloat(
                                        initialValue = 0f,
                                        targetValue = 360f,
                                        animationSpec = infiniteRepeatable(
                                            animation = tween(850, easing = LinearEasing),
                                            repeatMode = RepeatMode.Restart,
                                        ),
                                        label = "refresh_angle",
                                    ).value
                                } else {
                                    0f
                                }
                                IconButton(
                                    onClick = onRefresh,
                                    enabled = !state.refreshing,
                                ) {
                                    Icon(
                                        Icons.Default.Refresh,
                                        contentDescription = "Atualizar",
                                        tint = if (state.refreshing) colors.accent else colors.secondary,
                                        modifier = Modifier.graphicsLayer { rotationZ = refreshRotation },
                                    )
                                }
                                Button(
                                    onClick = onToggleMonitoring,
                                    enabled = canToggle,
                                    shape = RoundedCornerShape(8.dp),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = if (state.monitoring.running) colors.error else colors.accentFill,
                                        contentColor = Color.White,
                                        disabledContainerColor = colors.line,
                                        disabledContentColor = colors.muted,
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
                        AnimatedVisibility(visible = state.refreshing) {
                            Column(modifier = Modifier.fillMaxWidth().padding(top = 10.dp)) {
                                Text(
                                    text = "Atualizando…",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.muted,
                                )
                                Spacer(Modifier.height(4.dp))
                                LinearProgressIndicator(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(4.dp)
                                        .clip(RoundedCornerShape(4.dp)),
                                    color = colors.accentFill,
                                    trackColor = colors.line,
                                )
                            }
                        }
                    }

                    Spacer(Modifier.height(10.dp))

                    // Linha de título + botão Histórico Global (igual ao desktop)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "Produtos (${filteredProducts.size}/${state.products.size})",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                            color = colors.ink,
                        )
                        OutlinedButton(
                            onClick = onOpenGlobalHistory,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, colors.line),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Icon(Icons.Default.History, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.ink)
                            Spacer(Modifier.width(6.dp))
                            Text("Histórico global", style = MaterialTheme.typography.labelMedium, color = colors.ink)
                        }
                    }

                    Spacer(Modifier.height(8.dp))

                    // Filtro "Apenas disponíveis" acima dos filtros de plataforma
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.Start,
                    ) {
                        FilterChip(
                            selected = availableOnly,
                            onClick = { availableOnly = !availableOnly },
                            leadingIcon = if (availableOnly) {
                                { Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(16.dp)) }
                            } else null,
                            label = { Text("Apenas disponíveis") },
                            colors = FilterChipDefaults.filterChipColors(
                                selectedContainerColor = colors.green,
                                selectedLabelColor = Color.White,
                                selectedLeadingIconColor = Color.White,
                                containerColor = colors.paper,
                                labelColor = colors.secondary,
                            ),
                            border = FilterChipDefaults.filterChipBorder(true, availableOnly, borderColor = colors.line),
                        )
                    }

                    // Filtros de loja: Todas · Amazon · Mercado Livre
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                    ) {
                        val chipColors = FilterChipDefaults.filterChipColors(
                            selectedContainerColor = colors.ink,
                            selectedLabelColor = colors.paper,
                            containerColor = colors.paper,
                            labelColor = colors.secondary,
                        )
                        FilterChip(
                            selected = storeFilter == "all",
                            onClick = { storeFilter = "all" },
                            label = { Text("Todas") },
                            colors = chipColors,
                            border = FilterChipDefaults.filterChipBorder(true, storeFilter == "all", borderColor = colors.line),
                        )
                        FilterChip(
                            selected = storeFilter == "amazon",
                            onClick = { storeFilter = "amazon" },
                            label = { Text("Amazon") },
                            colors = chipColors,
                            border = FilterChipDefaults.filterChipBorder(true, storeFilter == "amazon", borderColor = colors.line),
                        )
                        FilterChip(
                            selected = storeFilter == "ml",
                            onClick = { storeFilter = "ml" },
                            label = { Text("Mercado Livre") },
                            colors = chipColors,
                            border = FilterChipDefaults.filterChipBorder(true, storeFilter == "ml", borderColor = colors.line),
                        )
                    }

                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = search,
                        onValueChange = { search = it },
                        placeholder = { Text("Buscar produto ou vendedor…", color = colors.muted) },
                        singleLine = true,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(4.dp))
                }
            }

            if (filteredProducts.isEmpty()) {
                item(key = "empty_state", contentType = "empty") {
                    VigiaCard(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = if (availableOnly) "Nenhum produto disponível agora" else "Nenhum produto no radar",
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.ink,
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = if (availableOnly) {
                                "Desative o filtro \"Apenas disponíveis\" para ver todos os produtos cadastrados."
                            } else {
                                "Toque no botão + para cadastrar ou use Compartilhar no app da Amazon / Mercado Livre."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.muted,
                        )
                    }
                }
            } else {
                items(
                    items = filteredProducts,
                    key = { it.id },
                    contentType = { "product_card" },
                ) { product ->
                    ProductCard(
                        product = product,
                        runtime = state.runtimeByProductId[product.id],
                        storeLastCycleAt = storeLastCycleAt[product.store],
                        onClick = onCardClick,
                        onEdit = onEditProduct,
                        onDelete = onDeleteProduct,
                    )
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

    // Sheet de Detalhes Completos do Produto (ao clicar no card)
    selectedProductForDetail?.let { detailProduct ->
        val currentProduct = state.products.firstOrNull { it.id == detailProduct.id } ?: detailProduct
        ProductDetailSheet(
            product = currentProduct,
            runtime = state.runtimeByProductId[currentProduct.id],
            storeLastCycleAt = storeLastCycleAt[currentProduct.store],
            onDismiss = { selectedProductForDetail = null },
            onOpenHistory = {
                selectedProductForDetail = null
                historyForProduct = currentProduct
            },
            onEdit = {
                selectedProductForDetail = null
                editingProduct = currentProduct
                prefillUrl = null
                showProductDialog = true
            },
            onDelete = {
                selectedProductForDetail = null
                productToDelete = currentProduct
            },
        )
    }

    // Sheet de Histórico de Disponibilidade filtrado para 1 produto
    historyForProduct?.let { targetProd ->
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        val prodTitle = targetProd.name.ifBlank {
            state.runtimeByProductId[targetProd.id]?.title ?: targetProd.title ?: targetProd.url
        }
        ModalBottomSheet(
            onDismissRequest = { historyForProduct = null },
            sheetState = sheetState,
            containerColor = colors.surface,
        ) {
            AvailabilityHistoryContent(
                entries = state.availabilityHistory,
                fixedProductId = targetProd.id,
                fixedProductTitle = prodTitle,
                onRefresh = onRefresh,
                modifier = Modifier.fillMaxHeight(0.88f),
            )
        }
    }

    if (showProductDialog) {
        ProductEditorDialog(
            existing = editingProduct,
            prefillUrl = prefillUrl,
            onDismiss = { showProductDialog = false },
            onConfirm = { url, name, target, quantity, alert, auto, sellerId, notifLevel, priority ->
                showProductDialog = false
                onSaveProduct(editingProduct?.id, url, name, target, quantity, alert, auto, sellerId, notifLevel, priority)
            },
        )
    }

    if (showComputersSheet) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { showComputersSheet = false },
            sheetState = sheetState,
            containerColor = colors.surface,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(start = 16.dp, end = 16.dp, bottom = 28.dp),
            ) {
                ComputersSection(
                    pcs = state.pcs,
                    onRefresh = onRefresh,
                    isOffline = state.isOffline,
                    offlineReason = state.offlineReason,
                    refreshing = state.refreshing,
                )
            }
        }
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
    storeLastCycleAt: String?,
    modifier: Modifier = Modifier,
    onClick: (ProductItem) -> Unit,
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

    val priceText = remember(runtime?.price) { VigiaFormatters.formatCurrency(runtime?.price) }
    val sellerDeliveryText = remember(runtime?.seller, runtime?.delivery) {
        val s = runtime?.seller?.takeIf { it.isNotBlank() } ?: "Não informado"
        val d = runtime?.delivery?.takeIf { it.isNotBlank() } ?: "Não informado"
        "Vendido por $s · Entregue por $d"
    }
    val effectiveLastCheck = remember(runtime?.lastCheckedAt, storeLastCycleAt) {
        listOfNotNull(runtime?.lastCheckedAt?.takeIf { it.isNotBlank() }, storeLastCycleAt?.takeIf { it.isNotBlank() }).maxOrNull()
    }
    val lastCheckShort = remember(effectiveLastCheck) {
        "Último: ${VigiaFormatters.formatDateTime(effectiveLastCheck, short = true)}"
    }

    VigiaCard(
        modifier = modifier
            .fillMaxWidth()
            .clickable { onClick(product) },
    ) {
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
                        text = "${if (isAmazon) "Amazon Brasil" else "Mercado Livre"} · $lastCheckShort",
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
            Column {
                Text(
                    text = priceText,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                    color = colors.ink,
                )
                val targetLabel = product.target?.let { "Alvo: ${VigiaFormatters.formatCurrency(it)}" } ?: "Sem alvo"
                Text(
                    text = "$targetLabel · ${VigiaFormatters.formatFreight(runtime?.freight)}",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.muted,
                )
            }
            VigiaPill(text = availText, backgroundColor = availBg, contentColor = availFg)
        }

        Spacer(Modifier.height(6.dp))
        Text(
            text = sellerDeliveryText,
            style = MaterialTheme.typography.bodySmall,
            color = colors.secondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )

        val flags = buildList {
            if (product.alert) add("Alerta")
            if (product.auto) add("Compra auto")
            if (product.store == "amazon" && product.priority) add("Prioridade")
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
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ProductDetailSheet(
    product: ProductItem,
    runtime: RuntimeProductState?,
    storeLastCycleAt: String?,
    onDismiss: () -> Unit,
    onOpenHistory: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    val context = LocalContext.current
    val colors = VigiaThemeColors.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val resolvedTitle = product.name.ifBlank { runtime?.title ?: product.title ?: product.url }
    val resolvedImage = runtime?.imageUrl ?: product.imageUrl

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
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                ProductThumbnail(imageUrl = resolvedImage, store = product.store, size = 68.dp)
                Spacer(Modifier.width(14.dp))
                Column(modifier = Modifier.weight(1f)) {
                    VigiaPill(
                        text = if (product.store == "amazon") "Amazon Brasil" else "Mercado Livre",
                        backgroundColor = colors.raised,
                        contentColor = colors.ink,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = resolvedTitle,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = colors.ink,
                    )
                }
            }

            HorizontalDivider(color = colors.line)

            DetailRow("Preço atual", VigiaFormatters.formatCurrency(runtime?.price))
            DetailRow("Frete", VigiaFormatters.formatFreight(runtime?.freight))
            DetailRow("Preço limite configurado", product.target?.let { VigiaFormatters.formatCurrency(it) } ?: "Sem limite")
            DetailRow("Quantidade desejada", "${product.quantity} un.")
            DetailRow("Vendido por", runtime?.seller?.takeIf { it.isNotBlank() } ?: "Não informado")
            if (!runtime?.sellerId.isNullOrBlank()) {
                DetailRow("ID do vendedor", runtime?.sellerId.orEmpty())
            }
            DetailRow("Entregue por", runtime?.delivery?.takeIf { it.isNotBlank() } ?: "Não informado")
            if (product.store == "ml") {
                DetailRow(
                    "Reputação",
                    VigiaFormatters.reputationLabel(runtime?.reputationLevel, runtime?.powerSellerStatus),
                )
            }
            val effectiveLastCheck = listOfNotNull(
                runtime?.lastCheckedAt?.takeIf { it.isNotBlank() },
                storeLastCycleAt?.takeIf { it.isNotBlank() },
            ).maxOrNull()
            DetailRow("Última varredura", VigiaFormatters.formatDateTime(effectiveLastCheck))

            if (!runtime?.eligibilityReason.isNullOrBlank()) {
                Text(
                    text = "Critério de disponibilidade: ${runtime?.eligibilityReason}",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.warning,
                )
            }
            if (!runtime?.error.isNullOrBlank()) {
                Text(
                    text = "Último erro: ${runtime?.error}",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.error,
                )
            }

            HorizontalDivider(color = colors.line)

            // Botão 1: Abrir link na loja
            Button(
                onClick = {
                    runCatching {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(product.url)))
                    }
                },
                shape = RoundedCornerShape(8.dp),
                colors = ButtonDefaults.buttonColors(containerColor = colors.accentFill, contentColor = Color.White),
                modifier = Modifier.fillMaxWidth().height(48.dp),
            ) {
                Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text("Abrir anúncio na loja", fontWeight = FontWeight.SemiBold)
            }

            // Botão 2: Histórico de disponibilidade deste produto
            OutlinedButton(
                onClick = onOpenHistory,
                shape = RoundedCornerShape(8.dp),
                border = BorderStroke(1.dp, colors.line),
                modifier = Modifier.fillMaxWidth().height(46.dp),
            ) {
                Icon(Icons.Default.History, contentDescription = null, modifier = Modifier.size(18.dp), tint = colors.ink)
                Spacer(Modifier.width(8.dp))
                Text("Histórico de disponibilidade deste produto", color = colors.ink)
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                    onClick = onEdit,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, colors.line),
                    modifier = Modifier.weight(1f).height(44.dp),
                ) {
                    Icon(Icons.Default.Edit, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.ink)
                    Spacer(Modifier.width(6.dp))
                    Text("Editar", color = colors.ink)
                }
                OutlinedButton(
                    onClick = onDelete,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, colors.error.copy(alpha = 0.4f)),
                    modifier = Modifier.weight(1f).height(44.dp),
                ) {
                    Icon(Icons.Default.Delete, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.error)
                    Spacer(Modifier.width(6.dp))
                    Text("Remover", color = colors.error)
                }
            }
        }
    }
}

@Composable
private fun DetailRow(label: String, value: String) {
    val colors = VigiaThemeColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.Top,
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.bodySmall,
            color = colors.muted,
            modifier = Modifier.weight(0.45f),
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = colors.ink,
            modifier = Modifier.weight(0.55f),
        )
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
        priority: Boolean,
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
    var priority by remember { mutableStateOf(existing?.priority ?: false) }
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
                Switch(checked = auto, onCheckedChange = {
                    auto = it
                    if (!it) priority = false
                })
            }
            if (detectedStore == "amazon") {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Prioridade (Buy Now direto · máx. 2)", color = colors.ink)
                    Switch(checked = priority, onCheckedChange = {
                        priority = it
                        if (it) auto = true
                    })
                }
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
                        onConfirm(url, name, parsedTarget, parsedQty, alert, auto, sellerId, notifLevel, priority)
                    },
                    modifier = Modifier.weight(1f).height(46.dp),
                ) { Text("Salvar", fontWeight = FontWeight.SemiBold) }
            }
        }
    }
}
