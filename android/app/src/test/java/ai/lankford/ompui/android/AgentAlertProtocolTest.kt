package ai.lankford.ompui.android

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.security.MessageDigest
import java.util.Base64

class AgentAlertProtocolTest {
    private val code = "A".repeat(32)
    private val token = "ompa_alert_" + "B".repeat(43)
    private val path = "/agents/v1/alerts"

    private fun fixture(block: (MockWebServer, PinnedHostTransport) -> Unit) {
        val certificate = HeldCertificate.Builder().ecdsa256().commonName("localhost").build()
        val digest = MessageDigest.getInstance("SHA-256").digest(certificate.certificate.publicKey.encoded)
        val pin = "sha256:" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        MockWebServer().use { server ->
            server.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            PinnedHostTransport("https://127.0.0.1:${server.port}", pin).use { block(server, it) }
        }
    }

    private fun json(text: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(text)

    @Test fun oneTimeExchangePollAndRevokeNeverCarryCookiesOrQueryCredentials() = fixture { server, client ->
        server.enqueue(json("""{"seq":7,"token":"$token"}""").addHeader("Set-Cookie", "omp_ui_token=general; Secure"))
        val pair = AgentAlertProtocol.pair(client, code)
        assertEquals(7L, pair.seq)
        assertEquals(token, pair.token)
        val first = server.takeRequest()
        assertEquals("POST", first.method)
        assertEquals(path, first.path)
        assertEquals("""{"pairingCode":"$code"}""", first.body.readUtf8())
        assertNull(first.getHeader("Cookie"))
        assertNull(first.getHeader("Authorization"))

        server.enqueue(json("""{"items":[
            {"id":"old","category":"urgent","seq":7},
            {"id":"first","category":"decision","seq":8},
            {"id":"first","category":"urgent","seq":9},
            {"seq":10,"category":"outcome","id":"second"}],"seq":11}"""))
        val page = checkNotNull(AgentAlertProtocol.poll(client, pair.token, pair.seq))
        assertEquals(setOf("first", "second"), page.ids)
        assertEquals(11L, page.seq)
        val poll = server.takeRequest()
        assertEquals(path, poll.path)
        assertEquals("POST", poll.method)
        assertEquals("Bearer $token", poll.getHeader("Authorization"))
        assertEquals("""{"after":7}""", poll.body.readUtf8())
        assertNull(poll.getHeader("Cookie"))

        server.enqueue(MockResponse().setResponseCode(204))
        AgentAlertProtocol.revoke(client, token)
        val revoke = server.takeRequest()
        assertEquals(path, revoke.path)
        assertEquals("DELETE", revoke.method)
        assertEquals(0L, revoke.bodySize)
        assertEquals("Bearer $token", revoke.getHeader("Authorization"))
        assertNull(revoke.getHeader("Cookie"))
    }

    @Test fun malformedOrOverbroadResponsesAreNotNotifications() = fixture { server, client ->
        for (body in listOf(
            """{"seq":1,"items":[{"id":"i","category":"urgent","seq":1,"body":"unexpected"}]}""",
            """{"seq":1,"items":[{"id":"i","category":"urgent","seq":2}]}""",
            """{"seq":1,"items":[{"id":"i","category":"message","seq":1}]}""",
            """{"seq":1,"items":[{"id":123,"category":"urgent","seq":1}]}""",
            """{"seq":"1","items":[]}""",
            """{"seq":1,"seq":2,"items":[]}""",
            """{"seq":1,"items":[]}{}""",
            """{"seq":1,"items":[]}""" + " ".repeat(65536),
        )) {
            server.enqueue(json(body))
            assertThrows(Exception::class.java) { AgentAlertProtocol.poll(client, token, 0) }
        }
        server.enqueue(json("""{"token":"general","seq":1}"""))
        assertThrows(Exception::class.java) { AgentAlertProtocol.pair(client, code) }
        assertThrows(IllegalArgumentException::class.java) { AgentAlertProtocol.poll(client, "general", 0) }
        assertThrows(IllegalArgumentException::class.java) { AgentAlertProtocol.pair(client, "https://other/?t=secret") }
    }

    @Test fun revokedHostIsDistinctFromTransientFailureOrRestoredCursor() = fixture { server, client ->
        for (status in listOf(401, 403, 404, 410)) {
            server.enqueue(MockResponse().setResponseCode(status))
            assertNull(AgentAlertProtocol.poll(client, token, 18))
        }
        server.enqueue(MockResponse().setResponseCode(503))
        assertThrows(Exception::class.java) { AgentAlertProtocol.poll(client, token, 18) }
        server.enqueue(json("""{"seq":2,"items":[]}"""))
        assertEquals(2L, AgentAlertProtocol.poll(client, token, 18)?.seq)
    }

    @Test fun redirectsAndChangedKeysNeverReceiveBearer() = fixture { server, client ->
        server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", "/login"))
        server.enqueue(json("""{"seq":0,"items":[]}"""))
        assertThrows(Exception::class.java) { AgentAlertProtocol.poll(client, token, 0) }
        assertEquals(1, server.requestCount)
        val unrelated = "sha256:" + Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(32))
        PinnedHostTransport(client.origin, unrelated).use { wrong ->
            val failure = assertThrows(Exception::class.java) { AgentAlertProtocol.poll(wrong, token, 0) }
            assertTrue(generateSequence<Throwable>(failure) { it.cause }.any { it is PinnedCertificateMismatchException })
        }
        assertEquals(1, server.requestCount)
    }

    @Test fun permissionKeyRecoversTheExactPinnedOriginAfterRenameAndReordering() {
        val saved = SavedHost("https://example.com", "Desktop", 1, "sha256:" + "A".repeat(43))
        val key = checkNotNull(AlertHost.from(saved)).key
        val other = saved.copy(origin = "https://example.com:8443", lastUsedMs = 4)
        val restored = checkNotNull(AlertHost.find(key, listOf(other, saved.copy(name = "Home", lastUsedMs = 2))))
        assertEquals(saved.origin, restored.origin)
        assertEquals(saved.tlsFingerprint, restored.pin)
        assertTrue(restored.matches(saved))
        assertFalse(restored.matches(other))
        assertNull(AlertHost.find(key, listOf(other)))
        assertNull(AlertHost.find(saved.origin, listOf(saved)))
    }

    @Test fun pendingPermissionCannotFollowAReplacedRevokedOrMalformedPin() {
        val saved = SavedHost("https://example.com", "Desktop", 1, "sha256:" + "A".repeat(43))
        val requested = checkNotNull(AlertHost.from(saved))
        val replacement = "sha256:" + alertDigest("replacement")
        for (pin in listOf(replacement, null, "", "sha256:broken")) {
            val current = saved.copy(tlsFingerprint = pin)
            assertFalse(requested.matches(current))
            assertNull(AlertHost.find(requested.key, listOf(current)))
        }
        assertFalse(requested.matches(null))
        assertNull(AlertHost.find(requested.key, emptyList()))
    }

    @Test fun queueIsOnlyAnExactMainFrameRouteOnAPinnedHost() {
        assertNull(AlertHost.from(SavedHost("https://example.com", "host", 0)))
        assertNull(AlertHost.from(SavedHost("http://example.com", "host", 0, "sha256:" + "A".repeat(43))))
        assertNotNull(AlertHost.from(SavedHost("https://example.com", "host", 0, "sha256:" + "A".repeat(43))))
        assertEquals("/", HostPolicy.pinnedViewTarget("/", "agents=queue", true))
        assertNull(HostPolicy.pinnedViewTarget("/", "agents=queue", false))
        assertNull(HostPolicy.pinnedViewTarget("/assets/app.js", "agents=queue", true))
        assertNull(HostPolicy.pinnedViewTarget("/", "agents=queue&t=x", true))
        assertNull(HostPolicy.pinnedViewTarget(path, null, true))
        assertNull(HostPolicy.pinnedTarget("/", "agents=queue"))
        assertThrows(IllegalArgumentException::class.java) { HostPolicy.endpoint("https://example.com/?agents=queue") }
    }
}
