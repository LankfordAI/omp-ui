package ai.lankford.ompui.android

import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class PinnedHostTransportTest {
    @Test
    fun markerMustBeARealHeadElement() {
        assertTrue(PinnedHostTransport.hasPinnedTransportMarker(
            "<html><head><meta name=\"omp-android-pinned-transport\" content=\"1\"></head></html>"))
        assertFalse(PinnedHostTransport.hasPinnedTransportMarker(
            "<html><head><!-- <meta name=\"omp-android-pinned-transport\" content=\"1\"> --></head></html>"))
        assertFalse(PinnedHostTransport.hasPinnedTransportMarker(
            "<html><head><script>document.write('<meta name=\"omp-android-pinned-transport\" content=\"1\">')</script></head></html>"))
    }
    private val closeables = mutableListOf<AutoCloseable>()

    @After
    fun tearDown() {
        closeables.asReversed().forEach { runCatching { it.close() } }
        closeables.clear()
    }

    private fun <T : AutoCloseable> track(resource: T): T = resource.also { closeables += it }

    private fun spkiFingerprint(cert: X509Certificate): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded)
        return "sha256:" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    private fun heldCert(
        commonName: String = "localhost",
        host: String = "localhost",
        keyPair: java.security.KeyPair? = null,
        durationDays: Long = 30,
        notBeforeOffsetMs: Long? = null,
        notAfterOffsetMs: Long? = null,
    ): HeldCertificate {
        val builder = HeldCertificate.Builder()
            .commonName(commonName)
            .addSubjectAlternativeName(host)
        if (keyPair != null) {
            builder.keyPair(keyPair)
        } else {
            builder.ecdsa256()
        }
        if (notBeforeOffsetMs != null && notAfterOffsetMs != null) {
            val now = System.currentTimeMillis()
            builder.validityInterval(now + notBeforeOffsetMs, now + notAfterOffsetMs)
        } else {
            builder.duration(durationDays, TimeUnit.DAYS)
        }
        return builder.build()
    }

    private fun tlsServer(
        cert: HeldCertificate,
        dispatcher: Dispatcher,
    ): MockWebServer {
        val certificates = HandshakeCertificates.Builder()
            .heldCertificate(cert)
            .build()
        return track(
            MockWebServer().apply {
                useHttps(certificates.sslSocketFactory(), false)
                this.dispatcher = dispatcher
                start(InetAddress.getLoopbackAddress(), 0)
            },
        )
    }

    private fun markedHtml(extra: String = ""): String = """
        <!doctype html>
        <html>
        <head>
          <meta charset="utf-8">
          <meta name="omp-android-pinned-transport" content="1">
          <title>omp-ui</title>
        </head>
        <body><div id="root">$extra</div></body>
        </html>
    """.trimIndent()

    @Test
    fun tokenSignInGetAndDualSocketUpgradeSucceedAgainstMatchingSelfSignedCert() {
        val cert = heldCert()
        val fp = spkiFingerprint(cert.certificate)
        val serverRequests = LinkedBlockingQueue<String>()
        val reliableIncoming = LinkedBlockingQueue<String>()
        val framesIncoming = LinkedBlockingQueue<ByteString>()
        val reliableServerClosed = CountDownLatch(1)
        val frameKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

        val server = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    val target = "${request.method} ${request.path} cookie=${request.getHeader("Cookie")}"
                    serverRequests.add(target)
                    return when {
                        request.requestUrl?.encodedPath == "/" && request.requestUrl?.queryParameter("t") == "pair+secret" -> MockResponse()
                            .setResponseCode(200)
                            .addHeader("Set-Cookie", "omp_ui_token=sess-tok-1; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=3600")
                            .setBody("landing")
                        request.path == "/" && request.getHeader("Cookie") == "omp_ui_token=sess-tok-1" -> MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "text/html; charset=utf-8")
                            .setBody(markedHtml("ok"))
                        request.path == "/assets/app.js?v=1" && request.getHeader("Cookie") == "omp_ui_token=sess-tok-1" -> MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "application/javascript")
                            .setBody("console.log('pinned');")
                        request.path == "/ws" && request.getHeader("Cookie") == "omp_ui_token=sess-tok-1" -> MockResponse()
                            .withWebSocketUpgrade(object : WebSocketListener() {
                                override fun onMessage(webSocket: WebSocket, text: String) {
                                    reliableIncoming.add(text)
                                    webSocket.send("pong:$text")
                                }

                                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                                    reliableServerClosed.countDown()
                                }
                            })
                        request.path == "/ws/frames?key=$frameKey" && request.getHeader("Cookie") == "omp_ui_token=sess-tok-1" -> MockResponse()
                            .withWebSocketUpgrade(object : WebSocketListener() {
                                override fun onOpen(webSocket: WebSocket, response: Response) {
                                    webSocket.send("frame-bytes".encodeUtf8())
                                }

                                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                                    framesIncoming.add(bytes)
                                }
                            })
                        else -> MockResponse().setResponseCode(404)
                    }
                }
            },
        )

        val origin = "https://localhost:${server.port}"
        val transport = track(PinnedHostTransport(origin, fp))

        val result = transport.signIn(SignIn.Token("pair+secret"))
        assertTrue(result is PinnedSignInResult.Accepted)
        val accepted = result as PinnedSignInResult.Accepted
        assertEquals("sess-tok-1", accepted.session.cookieValue)
        assertTrue(accepted.session.expiresAtMs > System.currentTimeMillis())
        assertTrue(accepted.html.contains("omp-android-pinned-transport"))

        val req1 = serverRequests.poll(2, TimeUnit.SECONDS)!!
        val req2 = serverRequests.poll(2, TimeUnit.SECONDS)
        assertTrue(req1.startsWith("GET /?t="))
        assertTrue(req1.endsWith(" cookie=null"))
        assertEquals("GET / cookie=omp_ui_token=sess-tok-1", req2)

        transport.get("/assets/app.js?v=1", accepted.session.cookieValue).use { resp ->
            assertEquals(200, resp.code)
            assertEquals("console.log('pinned');", resp.body!!.string())
        }

        val reliableOpen = CountDownLatch(1)
        val reliableReply = LinkedBlockingQueue<String>()
        val reliableWs = transport.openSocket(
            SocketLane.RELIABLE,
            null,
            accepted.session.cookieValue,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    reliableOpen.countDown()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    reliableReply.add(text)
                }
            },
        )
        assertTrue(reliableOpen.await(5, TimeUnit.SECONDS))
        assertTrue(reliableWs.send("ping"))
        assertEquals("pong:ping", reliableReply.poll(5, TimeUnit.SECONDS))
        assertEquals("ping", reliableIncoming.poll(5, TimeUnit.SECONDS))

        val frameOpen = CountDownLatch(1)
        val frameReceived = LinkedBlockingQueue<ByteString>()
        val framesWs = transport.openSocket(
            SocketLane.FRAMES,
            frameKey,
            accepted.session.cookieValue,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    frameOpen.countDown()
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    frameReceived.add(bytes)
                }
            },
        )
        assertTrue(frameOpen.await(5, TimeUnit.SECONDS))
        assertEquals("frame-bytes".encodeUtf8(), frameReceived.poll(5, TimeUnit.SECONDS))
        assertTrue(framesWs.send("ack".encodeUtf8()))
        assertEquals("ack".encodeUtf8(), framesIncoming.poll(5, TimeUnit.SECONDS))

        reliableWs.close(1000, "done")
        framesWs.close(1000, "done")
        assertTrue(reliableServerClosed.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun wrongKeyCausesMismatchBeforeAnyHttpBytesOrCredentialsAreSent() {
        val expectedCert = heldCert()
        val wrongCert = heldCert()
        val requestCount = AtomicInteger(0)

        val wrongServer = tlsServer(
            wrongCert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    requestCount.incrementAndGet()
                    return MockResponse().setResponseCode(200).setBody("should never be read")
                }
            },
        )

        val origin = "https://localhost:${wrongServer.port}"
        val transport = track(PinnedHostTransport(origin, spkiFingerprint(expectedCert.certificate)))

        assertEquals(
            PinnedSignInResult.Failed.CertificateMismatch,
            transport.signIn(SignIn.Password("super-secret-password")),
        )
        assertEquals(
            PinnedSignInResult.Failed.CertificateMismatch,
            transport.signIn(SignIn.Token("super-secret-token")),
        )
        assertEquals(
            PinnedSignInResult.Failed.CertificateMismatch,
            transport.bootstrap(PinnedSession("secret-cookie", System.currentTimeMillis() + 60_000)),
        )
        assertThrows(PinnedCertificateMismatchException::class.java) {
            try {
                transport.get("/assets/app.js", "secret-cookie").close()
            } catch (error: Throwable) {
                var cur: Throwable? = error
                while (cur != null) {
                    if (cur is PinnedCertificateMismatchException) throw cur
                    cur = cur.cause
                }
                throw error
            }
        }
        val socketFailure = AtomicReference<Throwable?>()
        val socketLatch = CountDownLatch(1)
        transport.openSocket(
            SocketLane.RELIABLE,
            null,
            "secret-cookie",
            object : WebSocketListener() {
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    socketFailure.set(t)
                    socketLatch.countDown()
                }
            },
        )
        assertTrue(socketLatch.await(5, TimeUnit.SECONDS))
        assertTrue(hasMismatchInCauseChain(socketFailure.get()))
        assertEquals(0, requestCount.get())
    }

    @Test
    fun rotatedCertificateWithSamePublicKeySucceedsOnNewHandshake() {
        val keyPairGen = KeyPairGenerator.getInstance("EC")
        keyPairGen.initialize(256)
        val sharedKeyPair = keyPairGen.generateKeyPair()

        val certOne = heldCert(commonName = "one", keyPair = sharedKeyPair)
        val certTwo = heldCert(commonName = "two", keyPair = sharedKeyPair)
        val fp = spkiFingerprint(certOne.certificate)
        assertEquals(fp, spkiFingerprint(certTwo.certificate))

        val handler = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/login" -> MockResponse()
                    .setResponseCode(302)
                    .addHeader("Location", "/")
                    .addHeader("Set-Cookie", "omp_ui_token=pw-sess-1; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=3600")
                "/" -> MockResponse()
                    .setResponseCode(200)
                    .addHeader("Content-Type", "text/html; charset=utf-8")
                    .setBody(markedHtml("rotated"))
                else -> MockResponse().setResponseCode(404)
            }
        }

        val serverOne = tlsServer(certOne, handler)
        val transportOne = track(PinnedHostTransport("https://localhost:${serverOne.port}", fp))
        val firstResult = transportOne.signIn(SignIn.Password("pw"))
        assertTrue(firstResult is PinnedSignInResult.Accepted)

        // Bind a second server on the exact same port after closing the first, using the rotated cert.
        val port = serverOne.port
        serverOne.close()
        val certificatesTwo = HandshakeCertificates.Builder()
            .heldCertificate(certTwo)
            .build()
        val serverTwo = track(
            MockWebServer().apply {
                useHttps(certificatesTwo.sslSocketFactory(), false)
                dispatcher = handler
                start(InetAddress.getLoopbackAddress(), port)
            },
        )

        // Fresh transport or new handshake after eviction accepts the rotated certificate with the same SPKI.
        val transportTwo = track(PinnedHostTransport("https://localhost:${serverTwo.port}", fp))
        val secondResult = transportTwo.signIn(SignIn.Password("pw"))
        assertTrue(secondResult is PinnedSignInResult.Accepted)
        assertEquals("pw-sess-1", (secondResult as PinnedSignInResult.Accepted).session.cookieValue)
    }

    @Test
    fun crossServerRedirectNeverContactsRedirectTargetAndFailsWithoutFollowing() {
        val serverCert = heldCert()
        val targetCert = heldCert()
        val targetHits = AtomicInteger(0)
        val targetServer = tlsServer(
            targetCert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    targetHits.incrementAndGet()
                    return MockResponse().setResponseCode(200).setBody(markedHtml("target"))
                }
            },
        )
        val targetUrl = "https://localhost:${targetServer.port}/"

        val sourceServer = tlsServer(
            serverCert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                    "/login" -> MockResponse()
                        .setResponseCode(302)
                        .addHeader("Location", targetUrl)
                        .addHeader("Set-Cookie", "omp_ui_token=sess; Path=/; HttpOnly; Secure; Max-Age=3600")
                    "/redirect" -> MockResponse()
                        .setResponseCode(302)
                        .addHeader("Location", targetUrl)
                    "/" -> MockResponse()
                        .setResponseCode(302)
                        .addHeader("Location", targetUrl)
                    else -> MockResponse().setResponseCode(404)
                }
            },
        )

        val transport = track(PinnedHostTransport("https://localhost:${sourceServer.port}", spkiFingerprint(serverCert.certificate)))
        assertEquals(PinnedSignInResult.Failed.Status(302), transport.signIn(SignIn.Password("pw")))
        assertEquals(PinnedSignInResult.Failed.Status(302), transport.bootstrap(null))
        transport.get("/redirect", "sess").use { resp ->
            assertEquals(302, resp.code)
        }
        assertEquals(0, targetHits.get())
    }

    @Test
    fun passwordSignInAndBootstrapHandleStatusesCookiesAndMarkerValidation() {
        val cert = heldCert()
        val mode = AtomicReference("ok")
        val seenRequests = LinkedBlockingQueue<RecordedRequest>()
        val server = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    seenRequests.add(request)
                    return when (mode.get()) {
                        "ok" -> when (request.path) {
                            "/login" -> MockResponse()
                                .setResponseCode(303)
                                .addHeader("Location", "/")
                                .addHeader("Set-Cookie", "omp_ui_token=pw-cookie; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=600")
                            "/" -> MockResponse()
                                .setResponseCode(200)
                                .addHeader("Content-Type", "text/html; charset=utf-8")
                                .setBody(markedHtml("ready"))
                            else -> MockResponse().setResponseCode(404)
                        }
                        "throttled" -> MockResponse().setResponseCode(429).addHeader("Retry-After", "17")
                        "rejected" -> MockResponse().setResponseCode(401)
                        "bundle-missing" -> MockResponse().setResponseCode(503).setBody("web bundle missing")
                        "marker-missing" -> MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "text/html")
                            .setBody("<html><head><title>no marker</title></head><body>hi</body></html>")
                        "oversized" -> MockResponse()
                            .setResponseCode(200)
                            .addHeader("Content-Type", "text/html")
                            .setBody(markedHtml("x".repeat(257 * 1024)))
                        "login-redirect" -> MockResponse().setResponseCode(302).addHeader("Location", "/login")
                        "bad-cookie-not-httponly" -> when (request.path) {
                            "/login" -> MockResponse()
                                .setResponseCode(302)
                                .addHeader("Location", "/")
                                .addHeader("Set-Cookie", "omp_ui_token=pw-cookie; Path=/; Secure; Max-Age=600")
                            else -> MockResponse().setResponseCode(200)
                        }
                        "duplicate-cookie" -> MockResponse()
                            .setResponseCode(200)
                            .addHeader("Set-Cookie", "omp_ui_token=one; Path=/; HttpOnly; Secure; Max-Age=600")
                            .addHeader("Set-Cookie", "omp_ui_token=two; Path=/; HttpOnly; Secure; Max-Age=600")
                        else -> MockResponse().setResponseCode(500)
                    }
                }
            },
        )

        val transport = track(PinnedHostTransport("https://localhost:${server.port}", spkiFingerprint(cert.certificate)))

        val accepted = transport.signIn(SignIn.Password("my secret")) as PinnedSignInResult.Accepted
        assertEquals("pw-cookie", accepted.session.cookieValue)
        val postReq = seenRequests.poll(2, TimeUnit.SECONDS)!!
        assertEquals("POST", postReq.method)
        assertEquals("/login", postReq.path)
        assertNull(postReq.getHeader("Cookie"))
        assertEquals("password=my%20secret", postReq.body.readUtf8())
        val bootstrapReq = seenRequests.poll(2, TimeUnit.SECONDS)!!
        assertEquals("GET", bootstrapReq.method)
        assertEquals("/", bootstrapReq.path)
        assertEquals("omp_ui_token=pw-cookie", bootstrapReq.getHeader("Cookie"))

        val reused = transport.bootstrap(accepted.session) as PinnedSignInResult.Accepted
        assertEquals(accepted.session, reused.session)

        mode.set("login-redirect")
        assertEquals(PinnedSignInResult.PasswordRequired, transport.bootstrap(null))

        mode.set("rejected")
        assertEquals(PinnedSignInResult.Rejected, transport.bootstrap(accepted.session))
        assertEquals(PinnedSignInResult.Rejected, transport.signIn(SignIn.Password("wrong")))

        mode.set("throttled")
        assertEquals(PinnedSignInResult.Throttled(17), transport.signIn(SignIn.Password("pw")))

        mode.set("bundle-missing")
        assertEquals(PinnedSignInResult.Failed.BundleMissing, transport.bootstrap(accepted.session))

        mode.set("marker-missing")
        assertEquals(PinnedSignInResult.Failed.MarkerMissing, transport.bootstrap(accepted.session))

        mode.set("oversized")
        assertEquals(PinnedSignInResult.Failed.MarkerMissing, transport.bootstrap(accepted.session))

        mode.set("bad-cookie-not-httponly")
        assertEquals(PinnedSignInResult.Failed.Status(302), transport.signIn(SignIn.Password("pw")))

        mode.set("duplicate-cookie")
        assertEquals(PinnedSignInResult.Failed.Status(200), transport.signIn(SignIn.Token("tok")))
    }

    @Test
    fun rejectsInvalidOriginsPinsPathsCredentialsAndFrameKeys() {
        val cert = heldCert()
        val fp = spkiFingerprint(cert.certificate)

        assertThrows(IllegalArgumentException::class.java) { PinnedHostTransport("http://localhost:3000", fp) }
        assertThrows(IllegalArgumentException::class.java) { PinnedHostTransport("https://localhost:443", fp) }
        assertThrows(IllegalArgumentException::class.java) { PinnedHostTransport("https://localhost/", fp) }
        assertThrows(IllegalArgumentException::class.java) { PinnedHostTransport("https://localhost", "sha1:abc") }
        assertThrows(IllegalArgumentException::class.java) {
            PinnedHostTransport("https://localhost", "sha256:" + "A".repeat(42) + "B")
        }

        val server = tlsServer(cert, object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = MockResponse().setResponseCode(200)
        })
        val transport = track(PinnedHostTransport("https://localhost:${server.port}", fp))

        listOf(
            "https://evil.example/",
            "//evil.example/",
            "relative/path",
            "/path#frag",
            "/path with space",
            "/path\\evil",
        ).forEach { badPath ->
            assertThrows(badPath, IllegalArgumentException::class.java) {
                transport.get(badPath, null).close()
            }
        }

        listOf("", "bad;cookie", "bad\ncookie", "bad cookie", "x".repeat(2049)).forEach { badCred ->
            assertThrows(IllegalArgumentException::class.java) {
                transport.get("/", badCred).close()
            }
        }

        assertThrows(IllegalArgumentException::class.java) {
            transport.openSocket(SocketLane.RELIABLE, "0".repeat(64), "valid-cred", object : WebSocketListener() {})
        }
        assertThrows(IllegalArgumentException::class.java) {
            transport.openSocket(SocketLane.FRAMES, null, "valid-cred", object : WebSocketListener() {})
        }
        assertThrows(IllegalArgumentException::class.java) {
            transport.openSocket(SocketLane.FRAMES, "0".repeat(63) + "F", "valid-cred", object : WebSocketListener() {})
        }
    }

    @Test
    fun expiredLeafCertificateFailsBeforeHttpBytes() {
        val expiredCert = heldCert(notBeforeOffsetMs = -120_000L, notAfterOffsetMs = -60_000L)
        val fp = spkiFingerprint(expiredCert.certificate)
        val hits = AtomicInteger(0)
        val server = tlsServer(
            expiredCert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    hits.incrementAndGet()
                    return MockResponse().setResponseCode(200)
                }
            },
        )

        val transport = track(PinnedHostTransport("https://localhost:${server.port}", fp))
        assertEquals(PinnedSignInResult.Failed.CertificateMismatch, transport.bootstrap(null))
        assertEquals(0, hits.get())
    }

    @Test
    fun closeCancelsActiveSocketsAndRejectsNewOperations() {
        val cert = heldCert()
        val fp = spkiFingerprint(cert.certificate)
        val socketOpened = CountDownLatch(1)
        val socketFailed = CountDownLatch(1)
        val server = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                    "/ws" -> MockResponse().withWebSocketUpgrade(object : WebSocketListener() {})
                    else -> MockResponse().setResponseCode(200).setBody("ok")
                }
            },
        )
        val transport = PinnedHostTransport("https://localhost:${server.port}", fp)
        transport.openSocket(
            SocketLane.RELIABLE,
            null,
            "cred",
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    socketOpened.countDown()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    socketFailed.countDown()
                }
            },
        )
        assertTrue(socketOpened.await(5, TimeUnit.SECONDS))
        transport.close()
        assertTrue(socketFailed.await(5, TimeUnit.SECONDS))
        assertThrows(IllegalStateException::class.java) { transport.get("/", null).close() }
        assertThrows(IllegalStateException::class.java) {
            transport.openSocket(SocketLane.RELIABLE, null, "cred", object : WebSocketListener() {})
        }
        assertEquals(PinnedSignInResult.Failed.Network, transport.bootstrap(null))
    }

    private fun hasMismatchInCauseChain(error: Throwable?): Boolean {
        var cur = error
        while (cur != null) {
            if (cur is PinnedCertificateMismatchException) return true
            cur = cur.cause
        }
        return false
    }
}
