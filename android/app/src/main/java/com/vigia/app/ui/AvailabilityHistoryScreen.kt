package com.vigia.app.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vigia.app.data.AvailabilityHistoryEntry
import com.vigia.app.ui.theme.VigiaCard
import com.vigia.app.ui.theme.VigiaPill
import com.vigia.app.ui.theme.VigiaThemeColors

@Composable
fun AvailabilityHistoryContent(
    entries: List<AvailabilityHistoryEntry>,
    fixedProductId: String? = null,
    fixedProductTitle: String? = null,
    onRefresh: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val colors = VigiaThemeColors.current
    var search by remember { mutableStateOf("") }
    var storeFilter by remember { mutableStateOf("all") }
    var periodDays by remember { mutableStateOf(0) } // 0 = todo, 1 = 24h, 7 = 7d, 30 = 30d
    var sortByLowestPrice by remember { mutableStateOf(false) }

    val filteredEntries by remember(entries, fixedProductId, search, storeFilter, periodDays, sortByLowestPrice) {
        derivedStateOf {
            val q = search.trim().lowercase()
            val cutoffMs = if (periodDays > 0) System.currentTimeMillis() - periodDays * 86_400_000L else 0L
            val base = entries.filter { row ->
                if (fixedProductId != null && row.productId != fixedProductId) return@filter false
                if (storeFilter != "all" && row.product.store != storeFilter) return@filter false
                if (cutoffMs > 0L && VigiaFormatters.parseEpochMillis(row.at) < cutoffMs) return@filter false
                if (q.isNotEmpty()) {
                    val hay = "${row.product.name.orEmpty()} ${row.product.title.orEmpty()} ${row.product.code.orEmpty()} ${row.product.seller.orEmpty()}".lowercase()
                    if (!hay.contains(q)) return@filter false
                }
                true
            }
            if (sortByLowestPrice) {
                base.sortedBy { it.product.price ?: Double.MAX_VALUE }
            } else {
                base.sortedByDescending { VigiaFormatters.parseEpochMillis(it.at) }
            }
        }
    }

    val minObservedPrice = remember(filteredEntries) {
        filteredEntries.mapNotNull { it.product.price }.minOrNull()
    }

    val chipColors = FilterChipDefaults.filterChipColors(
        selectedContainerColor = colors.ink,
        selectedLabelColor = colors.paper,
        containerColor = colors.paper,
        labelColor = colors.secondary,
    )

    LazyColumn(
        modifier = modifier.fillMaxSize().background(colors.surface),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "hist_header", contentType = "header") {
            Column {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = if (fixedProductId != null) "Histórico do produto" else "Histórico de disponibilidade",
                            style = MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.Bold,
                            color = colors.ink,
                        )
                        if (!fixedProductTitle.isNullOrBlank()) {
                            Text(
                                text = fixedProductTitle,
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.secondary,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    if (onRefresh != null) {
                        IconButton(onClick = onRefresh) {
                            Icon(Icons.Default.Refresh, contentDescription = "Atualizar", tint = colors.secondary)
                        }
                    }
                }

                Spacer(Modifier.height(8.dp))

                if (fixedProductId == null) {
                    OutlinedTextField(
                        value = search,
                        onValueChange = { search = it },
                        placeholder = { Text("Buscar por produto, código ou vendedor…", color = colors.muted) },
                        singleLine = true,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Spacer(Modifier.height(8.dp))

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                    ) {
                        listOf("all" to "Todas", "amazon" to "Amazon", "ml" to "Mercado Livre").forEach { (key, label) ->
                            FilterChip(
                                selected = storeFilter == key,
                                onClick = { storeFilter = key },
                                label = { Text(label) },
                                colors = chipColors,
                                border = FilterChipDefaults.filterChipBorder(true, storeFilter == key, borderColor = colors.line),
                            )
                        }
                    }
                }

                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                ) {
                    listOf(0 to "Todo período", 1 to "24h", 7 to "7 dias", 30 to "30 dias").forEach { (days, label) ->
                        FilterChip(
                            selected = periodDays == days,
                            onClick = { periodDays = days },
                            label = { Text(label) },
                            colors = chipColors,
                            border = FilterChipDefaults.filterChipBorder(true, periodDays == days, borderColor = colors.line),
                        )
                    }
                    FilterChip(
                        selected = sortByLowestPrice,
                        onClick = { sortByLowestPrice = !sortByLowestPrice },
                        label = { Text(if (sortByLowestPrice) "Menor preço" else "Mais recentes") },
                        colors = chipColors,
                        border = FilterChipDefaults.filterChipBorder(true, sortByLowestPrice, borderColor = colors.line),
                    )
                }

                Spacer(Modifier.height(6.dp))
                val minText = minObservedPrice?.let { " · Menor preço: ${VigiaFormatters.formatCurrency(it)}" }.orEmpty()
                Text(
                    text = "${filteredEntries.size} registro(s) confirmados$minText · Horário de Brasília",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.muted,
                )
            }
        }

        if (filteredEntries.isEmpty()) {
            item(key = "hist_empty", contentType = "empty") {
                VigiaCard(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "Nenhuma disponibilidade registrada neste filtro.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.muted,
                    )
                }
            }
        } else {
            items(
                items = filteredEntries,
                key = { it.id },
                contentType = { "history_card" },
            ) { row ->
                val p = row.product
                val title = p.name?.takeIf { it.isNotBlank() } ?: p.title?.takeIf { it.isNotBlank() } ?: p.code ?: "Produto"
                val storeLabel = if (p.store == "amazon") "Amazon Brasil" else "Mercado Livre"
                val eventLabel = if (row.type == "PRIMEIRA_OBSERVACAO_DISPONIVEL") "Primeira observação" else "Disponibilidade confirmada"

                VigiaCard(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.Top,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = title,
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.ink,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(2.dp))
                            Text(
                                text = "$storeLabel · $eventLabel · ${VigiaFormatters.formatDateTime(row.at)}",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.muted,
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        VigiaPill(
                            text = VigiaFormatters.formatCurrency(p.price),
                            backgroundColor = colors.greenWash,
                            contentColor = colors.green,
                        )
                    }

                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = "Vendido por: ${p.seller ?: "Não informado"} · Entregue por: ${p.delivery ?: "Não informado"}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.secondary,
                    )
                    Text(
                        text = "${VigiaFormatters.formatFreight(p.freight)}${if (p.store == "ml") " · Reputação: ${VigiaFormatters.reputationLabel(p.reputationLevel, p.powerSellerStatus)}" else ""}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.muted,
                    )

                    if (!p.url.isNullOrBlank()) {
                        Spacer(Modifier.height(8.dp))
                        OutlinedButton(
                            onClick = {
                                runCatching {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(p.url)))
                                }
                            },
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, colors.line),
                        ) {
                            Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.ink)
                            Spacer(Modifier.width(6.dp))
                            Text("Abrir na loja", color = colors.ink)
                        }
                    }
                }
            }
        }
    }
}
