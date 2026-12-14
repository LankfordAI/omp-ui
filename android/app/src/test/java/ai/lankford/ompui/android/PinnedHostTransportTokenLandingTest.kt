package ai.lankford.ompui.android

import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.Assert.assertEquals
import org.junit.Test
import java.net.InetAddress
import java.security.MessageDigest
import java.util.Base64

class PinnedHostTransportTokenLandingTest {
    @Test
    fun tokenLanding503ReportsBundleMissingWithoutFetchingBootstrap() {
        val cert = HeldCertificate.Builder()
            .commonName("localhost")
            .addSubjectAlternativeName("localhost")
            .ecdsa256()
            .build()
        val serverCertificates = HandshakeCertificates.Builder().heldCertificate(cert).build()
        val digest = MessageDigest.getInstance("SHA-256").digest(cert.certificate.publicKey.encoded)
        val fingerprint = "sha256:" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)

        MockWebServer().use { server ->
            server.useHttps(serverCertificates.sslSocketFactory(), false)
            server.enqueue(
                MockResponse().setResponseCode(503)
                    .addHeader("Set-Cookie", "omp_ui_token=issued; Path=/; HttpOnly; Secure; Max-Age=600"),
            )
            server.enqueue(MockResponse().setResponseCode(404))
            server.start(InetAddress.getLoopbackAddress(), 0)

            PinnedHostTransport("https://localhost:${server.port}", fingerprint).use { transport ->
                val result = transport.signIn(SignIn.Token("pair-secret"))

                assertEquals(PinnedSignInResult.Failed.BundleMissing, result)
                assertEquals("Only the token landing request should reach the host", 1, server.requestCount)
                val request = server.takeRequest()
                assertEquals("GET", request.method)
                assertEquals("/?t=pair-secret", request.path)
            }
        }
    }
}
