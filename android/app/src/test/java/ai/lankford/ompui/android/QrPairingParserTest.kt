package ai.lankford.ompui.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QrPairingParserTest {
    private val validFp = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"

    @Test
    fun acceptsValidPinnedPasswordLink() {
        val outcome = QrPairingParser.parse("https://192.168.1.20:4677/?fp=$validFp")
        assertTrue(outcome is QrScanOutcome.Valid)
        val endpoint = (outcome as QrScanOutcome.Valid).endpoint
        assertEquals("https://192.168.1.20:4677", endpoint.origin)
        assertEquals(validFp, endpoint.tlsFingerprint)
        assertNull(endpoint.token)
    }

    @Test
    fun acceptsValidPinnedTokenLink() {
        val outcome = QrPairingParser.parse("https://192.168.1.20:4677/?t=tok_abc123&fp=$validFp")
        assertTrue(outcome is QrScanOutcome.Valid)
        val endpoint = (outcome as QrScanOutcome.Valid).endpoint
        assertEquals("https://192.168.1.20:4677", endpoint.origin)
        assertEquals(validFp, endpoint.tlsFingerprint)
        assertEquals("tok_abc123", endpoint.token)
    }

    @Test
    fun acceptsValidUnpinnedHttpLink() {
        val outcome = QrPairingParser.parse("http://192.168.1.20:4677/?t=tok_abc123")
        assertTrue(outcome is QrScanOutcome.Valid)
        val endpoint = (outcome as QrScanOutcome.Valid).endpoint
        assertEquals("http://192.168.1.20:4677", endpoint.origin)
        assertNull(endpoint.tlsFingerprint)
        assertEquals("tok_abc123", endpoint.token)
    }

    @Test
    fun rejectsNonOmpUiAndUnsafePayloadsWithoutEchoingSecret() {
        val cases = listOf(
            "WIFI:T:WPA;S:MyNet;P:supersecretpass;;",
            "javascript:alert(1)",
            "intent://192.168.1.20:4677/#Intent;end",
            "https://192.168.1.20:4677/evil?fp=$validFp",
            "https://192.168.1.20:4677/?extra=1&fp=$validFp",
            "http://192.168.1.20:4677/?fp=$validFp",
            "https://192.168.1.20:4677/?fp=sha256:short",
        )
        for (raw in cases) {
            val outcome = QrPairingParser.parse(raw)
            assertTrue("Expected Invalid for $raw", outcome is QrScanOutcome.Invalid)
            val reason = (outcome as QrScanOutcome.Invalid).reason
            assertTrue(reason.isNotBlank())
            assertFalse("Reason must not echo raw secret", reason.contains("supersecretpass"))
        }
    }
}
