package ai.lankford.ompui.android

import okhttp3.Headers
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.ByteString.Companion.toByteString
import java.net.BindException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import javax.net.ServerSocketFactory
import javax.net.ssl.SSLSocketFactory

/**
 * Real loopback TLS test host backed by OkHttp [MockWebServer] and [HeldCertificate].
 *
 * Mirrors the desktop remote server contract for Android certificate pinning tests:
 * - Self-signed leaf certificate with canonical `sha256:<base64url>` SPKI fingerprint
 * - Password mode (`POST /login` -> 302 `/` + `Set-Cookie: omp_ui_token=...; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=...`)
 * - Token mode (`GET /?t=...` -> 200 HTML + `Set-Cookie: omp_ui_token=...`)
 * - Marker HTML (`<meta name="omp-android-pinned-transport" content="1">`) with a test script
 *   exercising `__ompAndroidPinnedSockets` for both `/ws` and `/ws/frames?key=...` (text + binary)
 * - `/healthz`, `/assets/...`, `/manifest.webmanifest`, `/icon.png`, and downloadable endpoints
 * - Key rotation / replacement on the same host:port via a dedicated replacement server or
 *   dynamic socket-factory swap
 */
internal class TestPinnedTlsHost(
    val host: String = "localhost",
    mode: AuthMode = AuthMode.PASSWORD,
    initialPassword: String = DEFAULT_PASSWORD,
    initialToken: String = DEFAULT_TOKEN,
    initialCookie: String = DEFAULT_COOKIE,
    initialMarkerEnabled: Boolean = true,
    initialBundleMissing: Boolean = false,
    port: Int = 0,
    heldCertificate: HeldCertificate = createCertificate(host),
) : AutoCloseable {

    enum class AuthMode { PASSWORD, TOKEN }

    data class RecordedCall(
        val method: String,
        val path: String,
        val headers: Map<String, String>,
        val body: String,
    )

    val authMode = AtomicReference(mode)
    val password = AtomicReference(initialPassword)
    val token = AtomicReference(initialToken)
    val activeCookie = AtomicReference(initialCookie)
    val markerEnabled = AtomicBoolean(initialMarkerEnabled)
    val bundleMissing = AtomicBoolean(initialBundleMissing)
    val throttledRetryAfterSeconds = AtomicReference<Int?>(null)
    val responseDelayMs = AtomicLong(0)
    val extraHeadHtml = AtomicReference("")
    val extraBodyHtml = AtomicReference("")
    val alertHandler = AtomicReference<((RecordedCall) -> MockResponse)?>(null)
    val assetScript = AtomicReference("window.pinnedAssetLoaded = true;")
    val downloadPayload = AtomicReference(DEFAULT_DOWNLOAD_PAYLOAD)

    val calls = ConcurrentLinkedQueue<RecordedCall>()
    val reliableMessages = ConcurrentLinkedQueue<String>()
    val frameMessages = ConcurrentLinkedQueue<String>()
    val frameKeys = ConcurrentLinkedQueue<String>()

    private val activeSockets = CopyOnWriteArrayList<WebSocket>()
    private val certificateRef = AtomicReference(heldCertificate)

    private val server: MockWebServer = MockWebServer()

    val port: Int
        get() = server.port

    val origin: String
        get() = "https://$host:$port"

    val fingerprint: String
        get() = spkiFingerprint(certificateRef.get())

    val pairingLink: String
        get() = when (authMode.get()) {
            AuthMode.PASSWORD -> "$origin/?fp=$fingerprint"
            AuthMode.TOKEN -> "$origin/?t=${URLEncoder.encode(token.get(), "UTF-8")}&fp=$fingerprint"
        }

    fun pairingLinkWith(
        fp: String = fingerprint,
        tokenValue: String? = if (authMode.get() == AuthMode.TOKEN) token.get() else null,
    ): String = buildString {
        append(origin)
        append("/?")
        if (tokenValue != null) {
            append("t=")
            append(URLEncoder.encode(tokenValue, "UTF-8"))
            append('&')
        }
        append("fp=")
        append(fp)
    }

    init {
        server.serverSocketFactory = object : ServerSocketFactory() {
            override fun createServerSocket(): ServerSocket = reusableServerSocket()
            override fun createServerSocket(port: Int): ServerSocket = reusableServerSocket()
            override fun createServerSocket(port: Int, backlog: Int): ServerSocket = reusableServerSocket()
            override fun createServerSocket(port: Int, backlog: Int, address: InetAddress): ServerSocket = reusableServerSocket()
            private fun reusableServerSocket(): ServerSocket = ServerSocket().apply { reuseAddress = true }
        }
        server.useHttps(buildSocketFactory(heldCertificate), tunnelProxy = false)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                return handle(request)
            }
        }
        server.start(InetAddress.getByName(host), port)
    }

    /**
     * Replaces the TLS certificate on a fresh [TestPinnedTlsHost] bound to the same [host] and [port].
     * Closes this instance first so the replacement takes over the exact canonical origin.
     */
    fun rotateKeyOnSameOrigin(
        newCertificate: HeldCertificate = createCertificate(host),
        newCookie: String = "cookie-after-rotation",
        newToken: String = "tok-after-rotation",
    ): TestPinnedTlsHost {
        val boundPort = port
        val mode = authMode.get()
        val currentPassword = password.get()
        val marker = markerEnabled.get()
        val missing = bundleMissing.get()
        close()
        awaitPortRelease(host, boundPort)
        return TestPinnedTlsHost(
            host = host,
            mode = mode,
            initialPassword = currentPassword,
            initialToken = newToken,
            initialCookie = newCookie,
            initialMarkerEnabled = marker,
            initialBundleMissing = missing,
            port = boundPort,
            heldCertificate = newCertificate,
        )
    }

    private fun awaitPortRelease(host: String, port: Int) {
        var failure: BindException? = null
        for (attempt in 0 until 200) {
            try {
                ServerSocket().use { socket ->
                    socket.reuseAddress = true
                    socket.bind(InetSocketAddress(InetAddress.getByName(host), port))
                }
                return
            } catch (error: BindException) {
                failure = error
                Thread.sleep(25)
            }
        }
        throw failure ?: IllegalStateException("TLS port did not become available")
    }

    fun clearRecorded() {
        calls.clear()
        reliableMessages.clear()
        frameMessages.clear()
        frameKeys.clear()
    }

    fun closeAllSockets(code: Int = 1001, reason: String = "closing") {
        activeSockets.forEach { runCatching { it.close(code, reason) } }
        activeSockets.clear()
    }

    override fun close() {
        activeSockets.forEach { runCatching { it.cancel() } }
        activeSockets.clear()
        runCatching { server.shutdown() }
    }

    private fun handle(request: RecordedRequest): MockResponse {
        val rawPath = request.path ?: "/"
        val method = request.method ?: "GET"
        val headersMap = request.headers.toLowercaseMap()
        val bodyText = request.body.clone().readUtf8()
        val call = RecordedCall(method, rawPath, headersMap, bodyText)
        calls.add(call)
        if (rawPath == "/agents/v1/alerts") alertHandler.get()?.let { return it(call) }

        val pathOnly = rawPath.substringBefore('?')
        val query = rawPath.substringAfter('?', "")
        val cookieValue = parseOmpCookie(headersMap["cookie"])
        val validCookie = activeCookie.get()
        val authedByCookie = cookieValue != null && cookieValue == validCookie

        if (pathOnly == "/ws" && isWebSocketUpgrade(headersMap)) {
            if (!authedByCookie) return plainResponse(401, "unauthorized")
            return handleReliableSocket()
        }

        if (pathOnly == "/ws/frames" && isWebSocketUpgrade(headersMap)) {
            if (!authedByCookie) return plainResponse(401, "unauthorized")
            val key = queryParam(query, "key")
            if (key == null || !FRAME_KEY_REGEX.matches(key)) {
                return plainResponse(400, "invalid frame key")
            }
            frameKeys.add(key)
            return handleFramesSocket(key)
        }

        val delayMs = responseDelayMs.get()
        if (delayMs > 0) {
            try {
                Thread.sleep(delayMs)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }

        if (method == "POST" && pathOnly == "/login") {
            return handleLogin(bodyText)
        }

        val queryToken = if (pathOnly == "/") queryParam(query, "t") else null
        val authedByQueryToken = authMode.get() == AuthMode.TOKEN && queryToken != null && queryToken == token.get()

        if (authedByCookie || authedByQueryToken) {
            val response = when {
                pathOnly == "/healthz" -> plainResponse(200, "ok")
                pathOnly == "/manifest.webmanifest" -> MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "application/manifest+json; charset=utf-8")
                    .setBody("""{"name":"omp-ui-test","start_url":"./"}""")
                pathOnly == "/icon.png" -> MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "image/png")
                    .setBody(okio.Buffer().write(TINY_PNG))
                pathOnly == "/assets/app.js" -> MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "application/javascript; charset=utf-8")
                    .setBody(assetScript.get())
                pathOnly == "/assets/download.txt" -> MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "text/plain; charset=utf-8")
                    .setHeader("Content-Disposition", "attachment; filename=\"pinned-test.txt\"")
                    .setBody(downloadPayload.get())
                pathOnly == "/" -> {
                    if (bundleMissing.get()) {
                        plainResponse(503, "Remote web bundle missing")
                    } else {
                        MockResponse()
                            .setResponseCode(200)
                            .setHeader("Content-Type", "text/html; charset=utf-8")
                            .setBody(
                                pinnedHtml(
                                    includeMarker = markerEnabled.get(),
                                    extraHead = extraHeadHtml.get(),
                                    extraBody = extraBodyHtml.get(),
                                ),
                            )
                    }
                }
                else -> plainResponse(404, "not found")
            }
            if (authedByQueryToken) {
                response.addHeader("Set-Cookie", buildSetCookie(validCookie))
            }
            return response
        }

        if (pathOnly == "/healthz") {
            return plainResponse(401, "unauthorized")
        }

        if (authMode.get() == AuthMode.PASSWORD) {
            if (pathOnly == "/login" && method == "GET") {
                return MockResponse()
                    .setResponseCode(200)
                    .setHeader("Content-Type", "text/html; charset=utf-8")
                    .setBody("<!doctype html><html><body><form method='post' action='/login'><input name='password'></form></body></html>")
            }
            if (method == "GET") {
                return MockResponse()
                    .setResponseCode(302)
                    .setHeader("Location", "/login")
                    .setBody("")
            }
        }

        return plainResponse(401, "unauthorized")
    }

    private fun handleLogin(bodyText: String): MockResponse {
        val retryAfter = throttledRetryAfterSeconds.get()
        if (retryAfter != null) {
            return MockResponse()
                .setResponseCode(429)
                .setHeader("Retry-After", retryAfter.toString())
                .setHeader("Content-Type", "text/plain; charset=utf-8")
                .setBody("Too many attempts")
        }
        val submittedPassword = queryParam(bodyText, "password")
        if (submittedPassword == null || submittedPassword != password.get()) {
            return plainResponse(401, "Wrong password")
        }
        return MockResponse()
            .setResponseCode(302)
            .setHeader("Location", "/")
            .addHeader("Set-Cookie", buildSetCookie(activeCookie.get()))
            .setBody("")
    }

    private fun handleReliableSocket(): MockResponse = MockResponse().withWebSocketUpgrade(
        object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                activeSockets.add(webSocket)
                webSocket.send("""{"t":"hello","lane":"reliable","frameKey":"$DEFAULT_FRAME_KEY"}""")
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                reliableMessages.add(text)
                when {
                    text == "ping-binary" -> webSocket.send(RELIABLE_BINARY_PAYLOAD.toByteString())
                    text == "close-normal" -> webSocket.close(1000, "done")
                    text.length <= 1024 -> webSocket.send("""{"t":"echo","lane":"reliable","data":${org.json.JSONObject.quote(text)}}""")
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(if (code == 1005) 1000 else code, reason)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                activeSockets.remove(webSocket)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                activeSockets.remove(webSocket)
            }
        },
    )

    private fun handleFramesSocket(key: String): MockResponse = MockResponse().withWebSocketUpgrade(
        object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                activeSockets.add(webSocket)
                webSocket.send("""{"t":"frame-ready","key":"$key"}""")
                webSocket.send(FRAME_BINARY_PAYLOAD.toByteString())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                frameMessages.add(text)
                if (text == "send-frame-2") {
                    webSocket.send(FRAME_BINARY_PAYLOAD_2.toByteString())
                } else {
                    webSocket.send("""{"t":"frame-ack","received":${org.json.JSONObject.quote(text)}}""")
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(if (code == 1005) 1000 else code, reason)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                activeSockets.remove(webSocket)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                activeSockets.remove(webSocket)
            }
        },
    )

    private fun buildSetCookie(value: String): String =
        "$COOKIE_NAME=$value; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=31536000"

    private fun plainResponse(code: Int, body: String): MockResponse = MockResponse()
        .setResponseCode(code)
        .setHeader("Content-Type", "text/plain; charset=utf-8")
        .setBody(body)

    private fun isWebSocketUpgrade(headers: Map<String, String>): Boolean =
        headers["upgrade"]?.equals("websocket", ignoreCase = true) == true

    private fun parseOmpCookie(cookieHeader: String?): String? {
        if (cookieHeader.isNullOrBlank()) return null
        for (part in cookieHeader.split(';')) {
            val eq = part.indexOf('=')
            if (eq < 0) continue
            if (part.substring(0, eq).trim() == COOKIE_NAME) {
                return part.substring(eq + 1).trim()
            }
        }
        return null
    }

    private fun queryParam(query: String, name: String): String? {
        if (query.isEmpty()) return null
        for (pair in query.split('&')) {
            val eq = pair.indexOf('=')
            val key = if (eq < 0) pair else pair.substring(0, eq)
            val decodedKey = runCatching { URLDecoder.decode(key, "UTF-8") }.getOrNull() ?: continue
            if (decodedKey == name) {
                if (eq < 0) return ""
                return runCatching { URLDecoder.decode(pair.substring(eq + 1), "UTF-8") }.getOrNull()
            }
        }
        return null
    }

    private fun Headers.toLowercaseMap(): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        for (index in 0 until size) {
            val key = name(index).lowercase(Locale.ROOT)
            val value = value(index)
            result[key] = if (result.containsKey(key)) "${result[key]}; $value" else value
        }
        return result
    }

    companion object {
        const val COOKIE_NAME = "omp_ui_token"
        const val DEFAULT_PASSWORD = "synthetic-password-1754"
        const val DEFAULT_TOKEN = "synthetic-token-1754"
        const val DEFAULT_COOKIE = "synthetic-derived-cookie-1754"
        const val DEFAULT_FRAME_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
        const val DEFAULT_DOWNLOAD_PAYLOAD = "pinned-download-payload-ok"

        val RELIABLE_BINARY_PAYLOAD = byteArrayOf(0x01, 0x02, 0x7f, 0x80.toByte(), 0xfe.toByte())
        val FRAME_BINARY_PAYLOAD = byteArrayOf(0x10, 0x20, 0x30, 0x40, 0x55, 0xaa.toByte(), 0xff.toByte())
        val FRAME_BINARY_PAYLOAD_2 = byteArrayOf(0x21, 0x22, 0x23, 0x24)

        // Minimal valid 1x1 PNG
        private val TINY_PNG = byteArrayOf(
            0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
            0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
            0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4.toByte(),
            0x89.toByte(), 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
            0x54, 0x78, 0x9c.toByte(), 0x63, 0x00, 0x01, 0x00, 0x00,
            0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4.toByte(), 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae.toByte(),
            0x42, 0x60, 0x82.toByte(),
        )

        private val FRAME_KEY_REGEX = Regex("^[0-9a-f]{64}$")

        fun createCertificate(host: String = "localhost"): HeldCertificate {
            val builder = HeldCertificate.Builder()
                .ecdsa256()
                .commonName(host)
                .addSubjectAlternativeName(host)
            if (host != "localhost") builder.addSubjectAlternativeName("localhost")
            if (host != "127.0.0.1") builder.addSubjectAlternativeName("127.0.0.1")
            return builder.build()
        }

        fun spkiFingerprint(certificate: HeldCertificate): String {
            val encoded = certificate.certificate.publicKey.encoded
            val digest = MessageDigest.getInstance("SHA-256").digest(encoded)
            val b64 = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
            return "sha256:$b64"
        }

        private fun buildSocketFactory(certificate: HeldCertificate): SSLSocketFactory =
            HandshakeCertificates.Builder()
                .heldCertificate(certificate)
                .build()
                .sslSocketFactory()

        fun expectedVirtualOrigin(origin: String, fingerprint: String): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest("$origin\n$fingerprint".toByteArray(Charsets.UTF_8))
            val suffix = digest.take(24).joinToString("") { "%02x".format(it) }
            return "https://omp-$suffix.invalid"
        }

        fun pinnedHtml(
            includeMarker: Boolean = true,
            extraHead: String = "",
            extraBody: String = "",
        ): String {
            val marker = if (includeMarker) {
                """<meta name="omp-android-pinned-transport" content="1">"""
            } else {
                ""
            }
            return """
                <!doctype html>
                <html>
                <head>
                  <meta charset="utf-8">
                  <meta name="viewport" content="width=device-width,initial-scale=1">
                  $marker
                  $extraHead
                </head>
                <body>
                  <a id="host-connection" href="omp-ui://host-connection" style="display:block;padding:16px">Host connection…</a>
                  <p id="signed-in">Pinned signed in</p>
                  <textarea id="draft"></textarea>
                  $extraBody
                  <script src="/assets/app.js"></script>
                  <script>
                    (function () {
                      const draft = document.querySelector('#draft');
                      draft.value = localStorage.getItem('pinned-test-draft') || '';
                      window.pinnedTest = {
                        events: [],
                        binaries: [],
                        nextId: 1,
                        bridgeAvailable: typeof window.__ompAndroidPinnedSockets === 'object' && window.__ompAndroidPinnedSockets !== null,
                        open(lane, key) {
                          const id = this.nextId++;
                          const payload = { op: 'open', id, lane };
                          if (key !== undefined) payload.key = key;
                          window.__ompAndroidPinnedSockets.postMessage(JSON.stringify(payload));
                          return id;
                        },
                        send(id, text) {
                          const encoded = new TextEncoder().encode(text);
                          const frame = new Uint8Array(4 + encoded.byteLength);
                          new DataView(frame.buffer).setUint32(0, id, false);
                          frame.set(encoded, 4);
                          window.__ompAndroidPinnedSockets.postMessage(frame.buffer);
                        },
                        sendJson(id, text) {
                          window.__ompAndroidPinnedSockets.postMessage(JSON.stringify({ op: 'send', id, text }));
                        },
                        close(id) {
                          window.__ompAndroidPinnedSockets.postMessage(JSON.stringify({ op: 'close', id }));
                        },
                      };
                      if (window.pinnedTest.bridgeAvailable) {
                        window.__ompAndroidPinnedSockets.addEventListener('message', function (ev) {
                          if (ev.data instanceof ArrayBuffer) {
                            const bytes = new Uint8Array(ev.data);
                            const id = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
                            window.pinnedTest.binaries.push({
                              id,
                              bytes: Array.from(bytes.slice(4)),
                            });
                          } else {
                            window.pinnedTest.events.push(JSON.parse(ev.data));
                          }
                        });
                      }
                      window.ready = true;
                    })();
                  </script>
                </body>
                </html>
            """.trimIndent()
        }
    }
}
