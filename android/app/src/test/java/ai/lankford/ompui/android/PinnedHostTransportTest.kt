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
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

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

                                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                                    webSocket.close(if (code == 1005) 1000 else code, reason)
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

                                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                                    webSocket.close(if (code == 1005) 1000 else code, reason)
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

        // Close the old pooled client connection before rebinding the exact same origin.
        val port = serverOne.port
        transportOne.close()
        serverOne.close()
        val certificatesTwo = HandshakeCertificates.Builder()
            .heldCertificate(certTwo)
            .build()
        var serverTwo: MockWebServer? = null
        var bindFailure: java.net.BindException? = null
        for (attempt in 0 until 200) {
            val candidate = MockWebServer().apply {
                useHttps(certificatesTwo.sslSocketFactory(), false)
                dispatcher = handler
            }
            try {
                candidate.start(InetAddress.getLoopbackAddress(), port)
                serverTwo = track(candidate)
                bindFailure = null
                break
            } catch (error: java.net.BindException) {
                bindFailure = error
                runCatching { candidate.close() }
                Thread.sleep(25)
            }
        }
        val runningServerTwo = serverTwo ?: throw (bindFailure ?: IllegalStateException("TLS server did not bind"))

        // Fresh transport or new handshake after eviction accepts the rotated certificate with the same SPKI.
        val transportTwo = track(PinnedHostTransport("https://localhost:${runningServerTwo.port}", fp))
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

    @Test
    fun largeAttachmentTextAbove16MiBRoundTripsOverRealTlsWithoutSplittingApplicationMessage() {
        val cert = heldCert()
        val serverReceived = LinkedBlockingQueue<String>()
        val server = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                    "/ws" -> MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onMessage(webSocket: WebSocket, text: String) {
                            serverReceived.add(text)
                            webSocket.send("ack:${text.length}")
                        }

                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(if (code == 1005) 1000 else code, reason)
                        }
                    })
                    else -> MockResponse().setResponseCode(404)
                }
            },
        )

        val sslContext = pinnedSslContext(cert.certificate)
        val clientReply = LinkedBlockingQueue<String>()
        val opened = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val request = okhttp3.Request.Builder()
            .url("https://localhost:${server.port}/ws")
            .build()

        val ws = PinnedRfc6455WebSocket.connect(
            request = request,
            sslContext = sslContext,
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened.countDown()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    clientReply.add(text)
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(if (code == 1005) 1000 else code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    closed.countDown()
                }
            },
        )
        track(AutoCloseable { ws.cancel() })
        assertTrue(opened.await(5, TimeUnit.SECONDS))

        // ~26.7 MiB JSON payload exceeding OkHttp RealWebSocket's 16 MiB single-message limit.
        val payloadSize = (26.7 * 1024 * 1024).toInt()
        val body = "a".repeat(payloadSize)
        val largeJson = """{"t":"req","id":1,"ch":"send","args":[{"attachment":"$body"}]}"""
        assertTrue(ws.send(largeJson))

        val decoded = serverReceived.poll(30, TimeUnit.SECONDS)
        assertEquals(largeJson, decoded)
        assertEquals("ack:${largeJson.length}", clientReply.poll(10, TimeUnit.SECONDS))

        ws.close(1000, "done")
        assertTrue(closed.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun outboundQueueLimitRejectsPromptlyAndInboundExceeding64MiBFailsBeforeBuffering() {
        val cert = heldCert()
        val server = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                    "/ws" -> MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(if (code == 1005) 1000 else code, reason)
                        }
                    })
                    else -> MockResponse().setResponseCode(404)
                }
            },
        )
        val opened = CountDownLatch(1)
        val ws = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${server.port}/ws").build(),
            sslContext = pinnedSslContext(cert.certificate),
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            maxMessageBytes = 1024L,
            maxQueuedBytes = 1500L,
            fragmentSizeBytes = 256,
            listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened.countDown()
                }
            },
        )
        track(AutoCloseable { ws.cancel() })
        assertTrue(opened.await(5, TimeUnit.SECONDS))

        // Exceeds maxMessageBytes (1024) -> promptly returns false without queuing
        assertFalse(ws.send("x".repeat(1025)))
        assertEquals(0L, ws.queueSize())
        ws.close(1000, "done")

        // Raw TLS server sending an unfragmented frame whose declared length > maxMessageBytes
        val rawServer = java.net.ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        track(rawServer)
        val certs = HandshakeCertificates.Builder().heldCertificate(cert).build()
        val serverThread = Thread({
            rawServer.accept().use { raw ->
                (certs.sslSocketFactory().createSocket(raw, "localhost", rawServer.localPort, true) as javax.net.ssl.SSLSocket).use { tls ->
                    tls.useClientMode = false
                    tls.startHandshake()
                    val inp = tls.inputStream.bufferedReader()
                    var secKey: String? = null
                    while (true) {
                        val line = inp.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.startsWith("Sec-WebSocket-Key:", ignoreCase = true)) {
                            secKey = line.substringAfter(':').trim()
                        }
                    }
                    val accept = Base64.getEncoder().encodeToString(
                        MessageDigest.getInstance("SHA-1")
                            .digest((secKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.ISO_8859_1)),
                    )
                    val out = tls.outputStream
                    out.write(
                        ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n")
                            .toByteArray(Charsets.ISO_8859_1),
                    )
                    // Header declaring a 100 MiB text frame without even sending payload bytes.
                    val len = 100L * 1024L * 1024L
                    out.write(
                        byteArrayOf(
                            0x81.toByte(),
                            127,
                            (len ushr 56).toByte(),
                            (len ushr 48).toByte(),
                            (len ushr 40).toByte(),
                            (len ushr 32).toByte(),
                            (len ushr 24).toByte(),
                            (len ushr 16).toByte(),
                            (len ushr 8).toByte(),
                            len.toByte(),
                        ),
                    )
                    out.flush()
                }
            }
        }, "oversized-header-server").apply { isDaemon = true; start() }
        track(AutoCloseable { serverThread.interrupt() })

        val failedOversized = CountDownLatch(1)
        val oversizedWs = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${rawServer.localPort}/ws").build(),
            sslContext = pinnedSslContext(cert.certificate),
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            listener = object : WebSocketListener() {
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    failedOversized.countDown()
                }
            },
        )
        track(AutoCloseable { oversizedWs.cancel() })
        assertTrue(failedOversized.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun stalledUpgradeCancelsWithoutLeakingOrDelaying() {
        val cert = heldCert()
        val server = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    Thread.sleep(5_000)
                    return MockResponse().setResponseCode(503)
                }
            },
        )
        val sslContext = pinnedSslContext(cert.certificate)
        val failed = CountDownLatch(1)
        val ws = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${server.port}/ws").build(),
            sslContext = sslContext,
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            listener = object : WebSocketListener() {
                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    failed.countDown()
                }
            },
        )
        Thread.sleep(100)
        val startNs = System.nanoTime()
        ws.cancel()
        assertTrue(failed.await(2, TimeUnit.SECONDS))
        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs)
        assertTrue("Expected prompt cancel, took ${elapsedMs}ms", elapsedMs < 2_000)
    }

    @Test
    fun peerEmptyCloseRepliesWith1000InsteadOf1005AndCompletesClose() {
        val cert = heldCert()
        val serverSocket = java.net.ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        track(serverSocket)
        val certificates = HandshakeCertificates.Builder().heldCertificate(cert).build()
        val serverTlsFactory = certificates.sslSocketFactory()
        val serverSawValidReply = CountDownLatch(1)
        val serverThread = Thread({
            serverSocket.accept().use { raw ->
                (serverTlsFactory.createSocket(raw, "localhost", serverSocket.localPort, true) as javax.net.ssl.SSLSocket).use { tls ->
                    tls.useClientMode = false
                    tls.startHandshake()
                    val inp = tls.inputStream.bufferedReader()
                    var secKey: String? = null
                    while (true) {
                        val line = inp.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.startsWith("Sec-WebSocket-Key:", ignoreCase = true)) {
                            secKey = line.substringAfter(':').trim()
                        }
                    }
                    val accept = Base64.getEncoder().encodeToString(
                        MessageDigest.getInstance("SHA-1")
                            .digest((secKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.ISO_8859_1)),
                    )
                    val out = tls.outputStream
                    out.write(
                        ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n")
                            .toByteArray(Charsets.ISO_8859_1),
                    )
                    // Send peer close frame with empty payload (code 1005 on client side).
                    out.write(byteArrayOf(0x88.toByte(), 0x00))
                    out.flush()

                    // Read client's close frame reply and verify it carries 1000, not 1005.
                    val b0 = tls.inputStream.read()
                    val b1 = tls.inputStream.read()
                    val len = b1 and 0x7f
                    val mask = ByteArray(4)
                    tls.inputStream.read(mask)
                    val payload = ByteArray(len)
                    tls.inputStream.read(payload)
                    for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i and 3].toInt()).toByte()
                    val replyCode = ((payload[0].toInt() and 0xff) shl 8) or (payload[1].toInt() and 0xff)
                    if ((b0 and 0x0f) == 0x08 && replyCode == 1000) {
                        serverSawValidReply.countDown()
                    }
                }
            }
        }, "raw-empty-close-server").apply { isDaemon = true; start() }
        track(AutoCloseable { serverThread.interrupt() })

        val opened = CountDownLatch(1)
        val closingCode = AtomicInteger(-1)
        val closedCode = AtomicInteger(-1)
        val closed = CountDownLatch(1)
        val ws = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${serverSocket.localPort}/ws").build(),
            sslContext = pinnedSslContext(cert.certificate),
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened.countDown()
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    closingCode.set(code)
                    webSocket.close(if (code == 1005) 1000 else code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    closedCode.set(code)
                    closed.countDown()
                }
            },
        )
        track(AutoCloseable { ws.cancel() })
        assertTrue(opened.await(5, TimeUnit.SECONDS))
        assertTrue(serverSawValidReply.await(5, TimeUnit.SECONDS))
        assertTrue(closed.await(5, TimeUnit.SECONDS))
        assertEquals(1005, closingCode.get())
        assertEquals(1005, closedCode.get())
    }

    @Test
    fun cleanCloseTerminatesBothWorkersInBothCloseOrderings() {
        val cert = heldCert()

        // 1. Client-initiated close -> server echoes close -> both reader & writer must terminate.
        val clientTerminated = CountDownLatch(1)
        val clientClosed = CountDownLatch(1)
        val clientOpened = CountDownLatch(1)
        val clientServer = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse =
                    MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                            webSocket.close(if (code == 1005) 1000 else code, reason)
                        }
                    })
            },
        )
        val clientWs = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${clientServer.port}/ws").build(),
            sslContext = pinnedSslContext(cert.certificate),
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    clientOpened.countDown()
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    clientClosed.countDown()
                }
            },
            onTerminate = { clientTerminated.countDown() },
        )
        track(AutoCloseable { clientWs.cancel() })
        assertTrue(clientOpened.await(5, TimeUnit.SECONDS))
        assertTrue(clientWs.close(1000, "client-first"))
        assertTrue(clientClosed.await(5, TimeUnit.SECONDS))
        assertTrue("Client-initiated clean close leaked writer or reader worker", clientTerminated.await(5, TimeUnit.SECONDS))

        // 2. Server-initiated close -> client replies -> both reader & writer must terminate.
        val serverTerminated = CountDownLatch(1)
        val serverClosed = CountDownLatch(1)
        val serverOpened = CountDownLatch(1)
        val serverInitiated = tlsServer(
            cert,
            object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse =
                    MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                        override fun onOpen(webSocket: WebSocket, response: Response) {
                            webSocket.close(1000, "server-first")
                        }
                    })
            },
        )
        val serverWs = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${serverInitiated.port}/ws").build(),
            sslContext = pinnedSslContext(cert.certificate),
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    serverOpened.countDown()
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(if (code == 1005) 1000 else code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    serverClosed.countDown()
                }
            },
            onTerminate = { serverTerminated.countDown() },
        )
        track(AutoCloseable { serverWs.cancel() })
        assertTrue(serverOpened.await(5, TimeUnit.SECONDS))
        assertTrue(serverClosed.await(5, TimeUnit.SECONDS))
        assertTrue("Server-initiated clean close leaked writer or reader worker", serverTerminated.await(5, TimeUnit.SECONDS))
    }

    @Test
    fun writerQueueBoundsEntriesBytesEmptyMessagesAndCoalescesPongsWithoutBlockingClose() {
        val cert = heldCert()
        val serverSocket = java.net.ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        track(serverSocket)
        val certificates = HandshakeCertificates.Builder().heldCertificate(cert).build()
        val serverTlsFactory = certificates.sslSocketFactory()
        val pauseReading = CountDownLatch(1)
        val serverThread = Thread({
            serverSocket.accept().use { raw ->
                (serverTlsFactory.createSocket(raw, "localhost", serverSocket.localPort, true) as javax.net.ssl.SSLSocket).use { tls ->
                    tls.useClientMode = false
                    tls.startHandshake()
                    val inp = tls.inputStream.bufferedReader()
                    var secKey: String? = null
                    while (true) {
                        val line = inp.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.startsWith("Sec-WebSocket-Key:", ignoreCase = true)) {
                            secKey = line.substringAfter(':').trim()
                        }
                    }
                    val accept = Base64.getEncoder().encodeToString(
                        MessageDigest.getInstance("SHA-1")
                            .digest((secKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.ISO_8859_1)),
                    )
                    val out = tls.outputStream
                    out.write(
                        ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n")
                            .toByteArray(Charsets.ISO_8859_1),
                    )
                    // Flood PING control frames while never reading client output so socket send buffer fills.
                    repeat(64) { idx ->
                        out.write(byteArrayOf(0x89.toByte(), 1, idx.toByte()))
                    }
                    out.flush()
                    pauseReading.await(10, TimeUnit.SECONDS)
                }
            }
        }, "backpressure-ws-server").apply { isDaemon = true; start() }
        track(AutoCloseable {
            pauseReading.countDown()
            serverThread.interrupt()
        })

        val opened = CountDownLatch(1)
        val terminated = CountDownLatch(1)
        val failed = CountDownLatch(1)
        val ws = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${serverSocket.localPort}/ws").build(),
            sslContext = pinnedSslContext(cert.certificate),
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            maxMessageBytes = 64 * 1024L,
            maxQueuedBytes = 128 * 1024L,
            maxQueuedEntries = 8,
            fragmentSizeBytes = 16 * 1024,
            closeDrainTimeoutMs = 500L,
            listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened.countDown()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    failed.countDown()
                }
            },
            onTerminate = { terminated.countDown() },
        )
        track(AutoCloseable { ws.cancel() })
        assertTrue(opened.await(5, TimeUnit.SECONDS))

        // First fill the kernel socket buffer using individually valid messages until enqueue rejects on bytes/entries.
        var rejectedValid = false
        val chunk = "q".repeat(32 * 1024)
        for (i in 0 until 200) {
            if (!ws.send(chunk)) {
                rejectedValid = true
                break
            }
        }
        assertTrue("Expected individually valid messages to hit byte/entry queue bound", rejectedValid)

        // Close must still make bounded progress and terminate workers even with a blocked writer.
        ws.close(1000, "overflow")
        assertTrue("Blocked writer close did not time out / fail promptly", failed.await(5, TimeUnit.SECONDS))
        assertTrue("Blocked writer workers did not terminate", terminated.await(5, TimeUnit.SECONDS))

        // Separate check: zero-byte messages must hit maxQueuedEntries before unbounded growth.
        val entryServerSocket = java.net.ServerSocket(0, 1, InetAddress.getLoopbackAddress())
        track(entryServerSocket)
        val entryPause = CountDownLatch(1)
        val entryServerThread = Thread({
            entryServerSocket.accept().use { raw ->
                (serverTlsFactory.createSocket(raw, "localhost", entryServerSocket.localPort, true) as javax.net.ssl.SSLSocket).use { tls ->
                    tls.useClientMode = false
                    tls.startHandshake()
                    val inp = tls.inputStream.bufferedReader()
                    var secKey: String? = null
                    while (true) {
                        val line = inp.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.startsWith("Sec-WebSocket-Key:", ignoreCase = true)) {
                            secKey = line.substringAfter(':').trim()
                        }
                    }
                    val accept = Base64.getEncoder().encodeToString(
                        MessageDigest.getInstance("SHA-1")
                            .digest((secKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.ISO_8859_1)),
                    )
                    tls.outputStream.write(
                        ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n")
                            .toByteArray(Charsets.ISO_8859_1),
                    )
                    tls.outputStream.flush()
                    entryPause.await(10, TimeUnit.SECONDS)
                }
            }
        }, "empty-entry-bound-server").apply { isDaemon = true; start() }
        track(AutoCloseable {
            entryPause.countDown()
            entryServerThread.interrupt()
        })

        val emptyOpened = CountDownLatch(1)
        val emptyWs = PinnedRfc6455WebSocket.connect(
            request = okhttp3.Request.Builder().url("https://localhost:${entryServerSocket.localPort}/ws").build(),
            sslContext = pinnedSslContext(cert.certificate),
            hostnameVerifier = HostnameVerifier { host, _ -> host.equals("localhost", ignoreCase = true) },
            maxMessageBytes = 1024L,
            maxQueuedBytes = 1024 * 1024L,
            maxQueuedEntries = 4,
            closeDrainTimeoutMs = 500L,
            listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    emptyOpened.countDown()
                }
            },
        )
        track(AutoCloseable { emptyWs.cancel() })
        assertTrue(emptyOpened.await(5, TimeUnit.SECONDS))
        var rejectedEmpty = false
        for (i in 0 until 20_000) {
            if (!emptyWs.send("")) {
                rejectedEmpty = true
                break
            }
        }
        assertTrue("Zero-byte messages bypassed maxQueuedEntries bound", rejectedEmpty)
        emptyWs.cancel()
    }

    @Test
    fun ipv6UpgradeSendsBracketedHostAuthorityWithNonDefaultPort() {
        val ipv6Loopback = InetAddress.getByName("::1")
        val cert = HeldCertificate.Builder()
            .commonName("::1")
            .addSubjectAlternativeName("::1")
            .keyPair(java.security.KeyPairGenerator.getInstance("EC").apply {
                initialize(java.security.spec.ECGenParameterSpec("secp256r1"))
            }.generateKeyPair())
            .build()
        val fp = spkiFingerprint(cert.certificate)
        val observedHostHeader = AtomicReference<String?>(null)
        val certificates = HandshakeCertificates.Builder().heldCertificate(cert).build()
        val serverSocket = java.net.ServerSocket(0, 1, ipv6Loopback)
        track(serverSocket)
        val serverPort = serverSocket.localPort
        val serverThread = Thread({
            serverSocket.accept().use { raw ->
                (certificates.sslSocketFactory().createSocket(raw, "::1", serverPort, true) as javax.net.ssl.SSLSocket).use { tls ->
                    tls.useClientMode = false
                    tls.startHandshake()
                    val inp = tls.inputStream.bufferedReader()
                    var secKey: String? = null
                    while (true) {
                        val line = inp.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.startsWith("Host:", ignoreCase = true)) {
                            observedHostHeader.set(line.substringAfter(':').trim())
                        }
                        if (line.startsWith("Sec-WebSocket-Key:", ignoreCase = true)) {
                            secKey = line.substringAfter(':').trim()
                        }
                    }
                    val accept = Base64.getEncoder().encodeToString(
                        MessageDigest.getInstance("SHA-1")
                            .digest((secKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.ISO_8859_1)),
                    )
                    val out = tls.outputStream
                    out.write(
                        ("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n")
                            .toByteArray(Charsets.ISO_8859_1),
                    )
                    out.flush()
                    // Wait for client close and echo it.
                    val b0 = tls.inputStream.read()
                    if (b0 != -1) {
                        out.write(byteArrayOf(0x88.toByte(), 2, 0x03, 0xE8.toByte()))
                        out.flush()
                    }
                }
            }
        }, "ipv6-ws-server").apply { isDaemon = true; start() }
        track(AutoCloseable { serverThread.interrupt() })

        val transport = track(PinnedHostTransport("https://[::1]:$serverPort", fp))
        val opened = CountDownLatch(1)
        val closed = CountDownLatch(1)
        val ws = transport.openSocket(
            SocketLane.RELIABLE,
            null,
            "ipv6-cred",
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened.countDown()
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    closed.countDown()
                }
            },
        )
        assertTrue(opened.await(5, TimeUnit.SECONDS))
        assertEquals("[::1]:$serverPort", observedHostHeader.get())
        ws.close(1000, "done")
        assertTrue(closed.await(5, TimeUnit.SECONDS))
    }

    private fun pinnedSslContext(leaf: X509Certificate): SSLContext {
        val tm = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
            override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
                if (chain.isNullOrEmpty() || chain[0] != leaf) {
                    throw java.security.cert.CertificateException("unexpected cert")
                }
            }
            override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        }
        return SSLContext.getInstance("TLS").apply {
            init(null, arrayOf<TrustManager>(tm), null)
        }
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
