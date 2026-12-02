package com.vigia.app.ui

import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

object VigiaFormatters {
    private val ptBr = Locale("pt", "BR")
    private val brasiliaZone = ZoneId.of("America/Sao_Paulo")
    private val fullDateFormatter = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm:ss", ptBr)
        .withZone(brasiliaZone)
    private val shortDateFormatter = DateTimeFormatter.ofPattern("dd/MM HH:mm", ptBr)
        .withZone(brasiliaZone)

    fun formatCurrency(value: Double?): String {
        if (value == null) return "Sem leitura"
        return String.format(ptBr, "R$ %.2f", value)
    }

    fun formatCents(cents: Long?): String {
        if (cents == null) return "Não informado"
        return String.format(ptBr, "R$ %.2f", cents / 100.0)
    }

    fun formatFreight(freight: Double?): String {
        return when {
            freight == null -> "Frete não informado"
            freight == 0.0 -> "Frete grátis"
            else -> String.format(ptBr, "Frete R$ %.2f", freight)
        }
    }

    fun formatDateTime(iso: String?, short: Boolean = false): String {
        if (iso.isNullOrBlank()) return "Ainda não consultado"
        return runCatching {
            val instant = Instant.parse(iso)
            if (short) shortDateFormatter.format(instant) else fullDateFormatter.format(instant)
        }.getOrDefault(iso)
    }

    fun parseEpochMillis(iso: String?): Long {
        if (iso.isNullOrBlank()) return 0L
        return runCatching { Instant.parse(iso).toEpochMilli() }.getOrDefault(0L)
    }

    fun reputationLabel(reputationLevel: String?, powerSellerStatus: String?): String {
        val rep = when (reputationLevel) {
            "5_green" -> "Verde (máxima)"
            "4_light_green" -> "Verde-claro"
            "3_yellow" -> "Amarela"
            "2_orange" -> "Laranja"
            "1_red" -> "Vermelha"
            else -> null
        }
        val medal = when (powerSellerStatus) {
            "platinum" -> "MercadoLíder Platinum"
            "gold" -> "MercadoLíder Gold"
            "silver" -> "MercadoLíder"
            else -> null
        }
        return listOfNotNull(rep, medal).joinToString(" · ").ifEmpty { "Não informada" }
    }

    fun purchaseStatusLabel(status: String): String = when (status.uppercase()) {
        "PIX_PENDING", "PIX_GERADO" -> "Pix aguardando pagamento"
        "CARD_PAID", "COMPLETED" -> "Pago no cartão"
        "QUEUED", "PAUSING_MONITORS", "REVALIDATING", "CART", "CHECKOUT", "FINALIZING", "IN_PROGRESS" -> "Em processamento"
        "WAITING_HUMAN" -> "Aguardando confirmação manual"
        "UNCERTAIN" -> "Conferir meus pedidos"
        "BLOCKED", "FAILED" -> "Compra bloqueada / falhou"
        "CANCELLED" -> "Cancelada"
        "CLOSED" -> "Revisada e encerrada"
        else -> status
    }

    fun paymentLabel(payment: String?): String = when (payment) {
        "pix" -> "Pix"
        "credit_card" -> "Cartão de crédito"
        "pix_with_discount" -> "Pix c/ desconto ou cartão"
        else -> "Não definido"
    }
}
