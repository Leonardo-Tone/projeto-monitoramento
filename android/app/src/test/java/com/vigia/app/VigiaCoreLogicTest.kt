package com.vigia.app

import com.vigia.app.data.NotificationTestUtils
import com.vigia.app.data.PkceUtils
import com.vigia.app.data.SemverUtils
import com.vigia.app.data.StoreDetector
import com.vigia.app.data.UpdateManifest
import com.vigia.app.data.UpdatePolicyUtils
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VigiaCoreLogicTest {
    @Test
    fun semverCompareHandlesUpgradeEqualAndDowngrade() {
        assertTrue(SemverUtils.compareSemver("0.2.2", "0.2.1") > 0)
        assertTrue(SemverUtils.compareSemver("1.0.0", "0.9.9") > 0)
        assertEquals(0, SemverUtils.compareSemver("v0.2.2", "0.2.2"))
        assertTrue(SemverUtils.compareSemver("0.2.0", "0.2.1") < 0)
        assertTrue(SemverUtils.compareSemver("0.1.9", "0.2.1") < 0)
    }

    @Test
    fun pkceS256ChallengeMatchesRfc7636Vector() {
        // RFC 7636 Appendix B test vector
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        val expected = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        assertEquals(expected, PkceUtils.s256Challenge(verifier))
    }

    @Test
    fun extractProductCodeSupportsAmazonAndMlCatalogAndDirect() {
        assertEquals("B0H77XCW4M", StoreDetector.extractProductCode("amazon", "https://www.amazon.com.br/dp/B0H77XCW4M?ref=abc"))
        assertEquals("B0HC8JZC1D", StoreDetector.extractProductCode("amazon", "https://www.amazon.com.br/gp/product/b0hc8jzc1d"))
        assertEquals("MLB5214725509", StoreDetector.extractProductCode("ml", "https://produto.mercadolivre.com.br/MLB-5214725509-_JM"))
        assertEquals("MLB7847389158", StoreDetector.extractProductCode("ml", "https://www.mercadolivre.com.br/produto/p/MLB2121809593?pdp_filters=item_id:MLB7847389158"))
        assertEquals("MLB7447214870", StoreDetector.extractProductCode("ml", "https://www.mercadolivre.com.br/produto/up/MLBU4784059111?pdp_filters=item_id%3AMLB7447214870"))
        assertNull(StoreDetector.extractProductCode("amazon", "https://www.amazon.com.br/"))
    }

    @Test
    fun notificationTestUtilsClampsDelayAndFormatsLabels() {
        assertEquals(0, NotificationTestUtils.clampDelaySeconds(-5))
        assertEquals(5, NotificationTestUtils.clampDelaySeconds(5))
        assertEquals(30, NotificationTestUtils.clampDelaySeconds(90))
        assertEquals("Forte", NotificationTestUtils.levelLabel("strong"))
        assertEquals("Extremo (chamada)", NotificationTestUtils.levelLabel("extreme"))
        assertTrue(NotificationTestUtils.levelDescription("strong").contains("vibração"))
    }

    @Test
    fun updatePolicyDistinguishesUpToDateSoftAndForceUpdate() {
        val manifest = UpdateManifest(
            available = true,
            version = "0.2.5",
            minSupportedVersion = "0.2.4",
        )
        // Atualizado
        val upToDate = UpdatePolicyUtils.evaluate("0.2.5", manifest)
        assertFalse(upToDate.hasUpdate)
        assertFalse(upToDate.forceRequired)

        // Soft update: >= minSupportedVersion, mas < latest
        val soft = UpdatePolicyUtils.evaluate("0.2.4", manifest)
        assertTrue(soft.hasUpdate)
        assertFalse(soft.forceRequired)

        // Force update: < minSupportedVersion
        val forced = UpdatePolicyUtils.evaluate("0.2.3", manifest)
        assertTrue(forced.hasUpdate)
        assertTrue(forced.forceRequired)

        // Segurança: sem versão mais nova disponível, nunca bloqueia
        val noUpgrade = UpdatePolicyUtils.evaluate(
            "0.2.5",
            UpdateManifest(available = true, version = "0.2.5", minSupportedVersion = "0.3.0"),
        )
        assertFalse(noUpgrade.hasUpdate)
        assertFalse(noUpgrade.forceRequired)
    }
}
