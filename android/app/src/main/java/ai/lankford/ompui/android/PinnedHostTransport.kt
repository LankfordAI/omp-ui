package ai.lankford.ompui.android

import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Cookie
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSource
import okio.ByteString
import okio.ForwardingSource
import okio.buffer
import java.net.Proxy
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.security.PublicKey
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

internal enum class SocketLane {
    RELIABLE,
    FRAMES,
}

internal class PinnedCertificateMismatchException(
    message: String,
    cause: Throwable? = null,
) : CertificateException(message, cause)

internal sealed interface PinnedSignInResult {
    data class Accepted(val html: String, val session: PinnedSession) : PinnedSignInResult
    data object Rejected : PinnedSignInResult
    data class Throttled(val retryAfterSeconds: Int?) : PinnedSignInResult
    data object PasswordRequired : PinnedSignInResult
    sealed interface Failed : PinnedSignInResult {
        data class Status(val code: Int) : Failed
        data object BundleMissing : Failed
        data object MarkerMissing : Failed
        data object CertificateMismatch : Failed
        data object Network : Failed
    }
}

/**
 * Isolated HTTPS + WebSocket transport pinned to a single canonical HTTPS origin and exact leaf
 * SPKI SHA-256 fingerprint (`sha256:<43 base64url chars>`).
 */
internal class PinnedHostTransport(
    val origin: String,
    val fingerprint: String,
    private val clockMs: () -> Long = System::currentTimeMillis,
) : AutoCloseable {
    private val baseUrl = parseCanonicalHttpsOrigin(origin)
    private val expectedSpkiSha256 = decodeCanonicalSpkiFingerprint(fingerprint)
    private val connectionPool = ConnectionPool()
    private val trustManager = PinnedSpkiTrustManager(expectedSpkiSha256)
    private val sslContext = SSLContext.getInstance("TLS").apply {
        init(null, arrayOf<TrustManager>(trustManager), SecureRandom())
    }
    private val hostnameVerifier = HostnameVerifier { hostname, _ ->
        hostname.equals(baseUrl.host, ignoreCase = true)
    }

    private val client: OkHttpClient = run {
        OkHttpClient.Builder()
            .protocols(listOf(Protocol.HTTP_1_1))
            .followRedirects(false)
            .followSslRedirects(false)
            .proxy(Proxy.NO_PROXY)
            .retryOnConnectionFailure(false)
            .connectionPool(connectionPool)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .hostnameVerifier(hostnameVerifier)
            .build()
    }

    private val openWebSockets = java.util.Collections.newSetFromMap(ConcurrentHashMap<WebSocket, Boolean>())
    private val activeCalls = ConcurrentHashMap.newKeySet<Call>()
    private val activeBodies = ConcurrentHashMap.newKeySet<ResponseBody>()

    @Volatile
    private var closed = false

    fun get(pathAndQuery: String, credential: String?, callReady: (Call) -> Unit = {}): Response {
        ensureOpen()
        val url = resolveOriginRelativeUrl(pathAndQuery)
        val builder = Request.Builder()
            .url(url)
            .header("Connection", "close")
            .get()
        if (credential != null) {
            builder.header("Cookie", "$COOKIE_NAME=${validateRawCredential(credential)}")
        }
        return execute(builder.build(), callReady)
    }

    /** A separate, fixed endpoint. Never attach a browser or pinned-session cookie. */
    fun alerts(json: String?, bearer: String?): Response {
        require(json != null || bearer != null)
        val request = Request.Builder()
            .url(baseUrl.newBuilder().encodedPath("/agents/v1/alerts").build())
            .header("Connection", "close")
            .header("Cache-Control", "no-store")
        if (bearer != null) request.header("Authorization", "Bearer $bearer")
        if (json == null) request.delete()
        else request.post(json.toRequestBody("application/json".toMediaType()))
        return execute(request.build()) { it.timeout().timeout(30, TimeUnit.SECONDS) }
    }

    fun bootstrap(session: PinnedSession?): PinnedSignInResult {
        if (closed) return PinnedSignInResult.Failed.Network
        val existing = session?.takeIf { it.expiresAtMs > clockMs() }
        val request = try {
            val builder = Request.Builder()
                .url(baseUrl.newBuilder().encodedPath("/").build())
                .header("Connection", "close")
                .get()
            if (existing != null) {
                builder.header("Cookie", "$COOKIE_NAME=${validateRawCredential(existing.cookieValue)}")
            }
            builder.build()
        } catch (_: IllegalArgumentException) {
            return PinnedSignInResult.Rejected
        }
        return try {
            execute(request).use { response ->
                classifyBootstrapResponse(response, existing)
            }
        } catch (error: Throwable) {
            mapTransportFailure(error)
        }
    }

    fun signIn(signIn: SignIn): PinnedSignInResult {
        if (closed) return PinnedSignInResult.Failed.Network
        return when (signIn) {
            is SignIn.Token -> signInWithToken(signIn)
            is SignIn.Password -> signInWithPassword(signIn)
        }
    }

    fun openSocket(
        lane: SocketLane,
        key: String?,
        credential: String,
        listener: WebSocketListener,
    ): WebSocket {
        ensureOpen()
        val validatedCredential = validateRawCredential(credential)
        val url = when (lane) {
            SocketLane.RELIABLE -> {
                require(key == null) { "Reliable socket must not carry a frame key." }
                baseUrl.newBuilder()
                    .encodedPath("/ws")
                    .build()
            }
            SocketLane.FRAMES -> {
                require(key != null && FRAME_KEY_REGEX.matches(key)) {
                    "Frame socket requires a 64-character lowercase hex key."
                }
                baseUrl.newBuilder()
                    .encodedPath("/ws/frames")
                    .addQueryParameter("key", key)
                    .build()
            }
        }
        val request = Request.Builder()
            .url(url)
            .header("Cookie", "$COOKIE_NAME=$validatedCredential")
            .build()
        val trackedListener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (closed) {
                    openWebSockets.remove(webSocket)
                    webSocket.cancel()
                    return
                }
                listener.onOpen(webSocket, response)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                listener.onMessage(webSocket, text)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                listener.onMessage(webSocket, bytes)
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                listener.onClosing(webSocket, code, reason)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                openWebSockets.remove(webSocket)
                listener.onClosed(webSocket, code, reason)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                openWebSockets.remove(webSocket)
                listener.onFailure(webSocket, t, response)
            }
        }
        val socketRef = java.util.concurrent.atomic.AtomicReference<WebSocket?>()
        val terminated = java.util.concurrent.atomic.AtomicBoolean(false)
        val socket = PinnedRfc6455WebSocket.connect(
            request = request,
            sslContext = sslContext,
            hostnameVerifier = hostnameVerifier,
            listener = trackedListener,
            onTerminate = {
                terminated.set(true)
                socketRef.get()?.let { openWebSockets.remove(it) }
            },
        )
        socketRef.set(socket)
        openWebSockets.add(socket)
        if (terminated.get()) openWebSockets.remove(socket)
        if (closed) {
            openWebSockets.remove(socket)
            socket.cancel()
        }
        return socket
    }

    override fun close() {
        if (closed) return
        closed = true
        val sockets = openWebSockets.toList()
        val calls = activeCalls.toList()
        val bodies = activeBodies.toList()
        openWebSockets.clear()
        activeCalls.clear()
        activeBodies.clear()
        // TLS close_notify and OkHttp pool eviction can write to the socket. Activity retirement
        // runs on Android's main thread, so finish network shutdown on a daemon worker.
        Thread({
            for (socket in sockets) socket.cancel()
            for (call in calls) call.cancel()
            for (body in bodies) runCatching { body.close() }
            client.dispatcher.cancelAll()
            connectionPool.evictAll()
            client.dispatcher.executorService.shutdown()
        }, "pinned-transport-close-${baseUrl.host}").apply { isDaemon = true }.start()
    }

    private fun execute(request: Request, callReady: (Call) -> Unit = {}): Response {
        ensureOpen()
        val call = client.newCall(request)
        activeCalls.add(call)
        if (closed) {
            activeCalls.remove(call)
            call.cancel()
            ensureOpen()
        }
        callReady(call)
        var response: Response? = null
        try {
            val executed = call.execute()
            response = executed
            if (closed) {
                executed.close()
                activeCalls.remove(call)
                ensureOpen()
            }
            val body = executed.body
            if (body == null) {
                activeCalls.remove(call)
                return executed
            }
            lateinit var tracked: ResponseBody
            val source = object : ForwardingSource(body.source()) {
                override fun close() {
                    try {
                        super.close()
                    } finally {
                        body.close()
                        activeCalls.remove(call)
                        activeBodies.remove(tracked)
                    }
                }
            }.buffer()
            tracked = object : ResponseBody() {
                override fun contentType() = body.contentType()
                override fun contentLength() = body.contentLength()
                override fun source(): BufferedSource = source
            }
            activeBodies.add(tracked)
            if (closed) {
                tracked.close()
                ensureOpen()
            }
            return executed.newBuilder().body(tracked).build()
        } catch (error: Throwable) {
            response?.close()
            activeCalls.remove(call)
            throw error
        }
    }

    private fun signInWithToken(signIn: SignIn.Token): PinnedSignInResult {
        val secret = signIn.secret
        if (secret.isBlank() || secret.length > 2048 || secret.any { it.isISOControl() }) {
            return PinnedSignInResult.Rejected
        }
        val tokenUrl = baseUrl.newBuilder()
            .encodedPath("/")
            .addQueryParameter("t", secret)
            .build()
        val authRequest = Request.Builder()
            .url(tokenUrl)
            .header("Connection", "close")
            .get()
            .build()
        return try {
            val session = execute(authRequest).use { response ->
                when (response.code) {
                    200 -> extractSession(response, tokenUrl) ?: return PinnedSignInResult.Failed.Status(200)
                    401 -> return PinnedSignInResult.Rejected
                    429 -> return PinnedSignInResult.Throttled(parseRetryAfter(response.header("Retry-After")))
                    503 -> return PinnedSignInResult.Failed.BundleMissing
                    else -> return PinnedSignInResult.Failed.Status(response.code)
                }
            }
            fetchAuthenticatedBootstrap(session)
        } catch (error: Throwable) {
            mapTransportFailure(error)
        }
    }

    private fun signInWithPassword(signIn: SignIn.Password): PinnedSignInResult {
        val loginUrl = baseUrl.newBuilder().encodedPath("/login").build()
        val body = FormBody.Builder(Charsets.UTF_8)
            .add("password", signIn.secret)
            .build()
        val request = Request.Builder()
            .url(loginUrl)
            .header("Connection", "close")
            .post(body)
            .build()
        return try {
            val session = execute(request).use { response ->
                when (response.code) {
                    302, 303 -> {
                        val location = response.header("Location")
                        if (!isSameOriginRootRedirect(location)) {
                            return PinnedSignInResult.Failed.Status(response.code)
                        }
                        extractSession(response, loginUrl) ?: return PinnedSignInResult.Failed.Status(response.code)
                    }
                    400, 401 -> return PinnedSignInResult.Rejected
                    429 -> return PinnedSignInResult.Throttled(parseRetryAfter(response.header("Retry-After")))
                    else -> return PinnedSignInResult.Failed.Status(response.code)
                }
            }
            fetchAuthenticatedBootstrap(session)
        } catch (error: Throwable) {
            mapTransportFailure(error)
        }
    }

    private fun fetchAuthenticatedBootstrap(session: PinnedSession): PinnedSignInResult {
        val rootUrl = baseUrl.newBuilder().encodedPath("/").build()
        val request = Request.Builder()
            .url(rootUrl)
            .header("Connection", "close")
            .header("Cookie", "$COOKIE_NAME=${session.cookieValue}")
            .get()
            .build()
        return execute(request).use { response ->
            classifyBootstrapResponse(response, session)
        }
    }

    private fun classifyBootstrapResponse(
        response: Response,
        session: PinnedSession?,
    ): PinnedSignInResult {
        val code = response.code
        return when {
            code == 200 -> {
                if (session == null) {
                    // An unauthenticated GET / must never manufacture an Accepted session.
                    return PinnedSignInResult.Failed.Status(200)
                }
                val contentType = response.header("Content-Type")
                if (!isHtmlContentType(contentType)) {
                    return PinnedSignInResult.Failed.MarkerMissing
                }
                val html = readBoundedUtf8Body(response) ?: return PinnedSignInResult.Failed.MarkerMissing
                if (!hasPinnedTransportMarker(html)) {
                    return PinnedSignInResult.Failed.MarkerMissing
                }
                PinnedSignInResult.Accepted(html, session)
            }
            code == 302 || code == 303 -> {
                val location = response.header("Location")
                if (isSameOriginLoginRedirect(location)) PinnedSignInResult.PasswordRequired
                else PinnedSignInResult.Failed.Status(code)
            }
            code == 401 -> PinnedSignInResult.Rejected
            code == 429 -> PinnedSignInResult.Throttled(parseRetryAfter(response.header("Retry-After")))
            code == 503 -> PinnedSignInResult.Failed.BundleMissing
            else -> PinnedSignInResult.Failed.Status(code)
        }
    }

    private fun extractSession(response: Response, requestUrl: okhttp3.HttpUrl): PinnedSession? {
        val setCookies = response.headers("Set-Cookie")
        if (setCookies.isEmpty()) return null
        val nowMs = clockMs()
        val matchingHeaders = setCookies.filter { header ->
            Cookie.parse(requestUrl, header)?.name == COOKIE_NAME
        }
        if (matchingHeaders.size != 1) return null
        val cookie = Cookie.parse(requestUrl, matchingHeaders.single()) ?: return null
        if (!cookie.hostOnly || !cookie.secure || !cookie.httpOnly || cookie.path != "/") return null
        if (!cookie.domain.equals(baseUrl.host, ignoreCase = true)) return null
        if (!cookie.persistent || cookie.expiresAt <= nowMs) return null
        val validated = try {
            validateRawCredential(cookie.value)
        } catch (_: IllegalArgumentException) {
            return null
        }
        return PinnedSession(validated, cookie.expiresAt)
    }

    private fun isSameOriginRootRedirect(location: String?): Boolean {
        if (location == null) return false
        val resolved = baseUrl.resolve(location) ?: return false
        return sameOrigin(resolved, baseUrl) && resolved.encodedPath == "/" && resolved.encodedQuery == null && resolved.fragment == null
    }

    private fun isSameOriginLoginRedirect(location: String?): Boolean {
        if (location == null) return false
        val resolved = baseUrl.resolve(location) ?: return false
        return sameOrigin(resolved, baseUrl) && resolved.encodedPath == "/login" && resolved.encodedQuery == null && resolved.fragment == null
    }

    private fun resolveOriginRelativeUrl(pathAndQuery: String): okhttp3.HttpUrl {
        require(pathAndQuery.startsWith("/")) { "Path must start with '/'." }
        require(!pathAndQuery.startsWith("//")) { "Protocol-relative paths are not allowed." }
        require(pathAndQuery.none { it.isWhitespace() || it.isISOControl() || it == '\\' }) {
            "Path contains illegal characters."
        }
        require(!pathAndQuery.contains('#')) { "Fragments are not allowed." }
        val resolved = baseUrl.resolve(pathAndQuery)
            ?: throw IllegalArgumentException("Invalid origin-relative path.")
        require(sameOrigin(resolved, baseUrl)) { "Resolved URL escaped origin." }
        return resolved
    }

    private fun ensureOpen() {
        check(!closed) { "PinnedHostTransport is closed." }
    }

    private class PinnedSpkiTrustManager(
        private val expectedSpkiSha256: ByteArray,
    ) : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            throw CertificateException("Client certificates are not supported.")
        }

        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
            if (chain.isNullOrEmpty()) {
                throw PinnedCertificateMismatchException("Server presented an empty certificate chain.")
            }
            val leaf = chain[0]
            try {
                leaf.checkValidity()
            } catch (error: CertificateException) {
                throw PinnedCertificateMismatchException("Server leaf certificate is not currently valid.", error)
            }
            val actualDigest = try {
                spkiSha256(leaf.publicKey)
            } catch (error: Throwable) {
                throw PinnedCertificateMismatchException("Server leaf certificate SPKI could not be hashed.", error)
            }
            if (!MessageDigest.isEqual(actualDigest, expectedSpkiSha256)) {
                throw PinnedCertificateMismatchException("Server certificate SPKI does not match the pinned fingerprint.")
            }
        }

        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

        private fun spkiSha256(publicKey: PublicKey?): ByteArray {
            val encoded = publicKey?.encoded
                ?: throw CertificateException("Leaf certificate public key has no X.509 SPKI encoding.")
            if (encoded.isEmpty()) {
                throw CertificateException("Leaf certificate SPKI encoding is empty.")
            }
            return MessageDigest.getInstance("SHA-256").digest(encoded)
        }
    }

    companion object {
        private const val COOKIE_NAME = "omp_ui_token"
        private const val FINGERPRINT_PREFIX = "sha256:"
        private const val MAX_BOOTSTRAP_BYTES = 256 * 1024
        private const val MAX_CREDENTIAL_LENGTH = 2048
        private val FINGERPRINT_REGEX = Regex("^sha256:[A-Za-z0-9_-]{43}$")
        private val FRAME_KEY_REGEX = Regex("^[0-9a-f]{64}$")
        private val HEAD_OPEN_REGEX = Regex("<head(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE)
        private val HEAD_CLOSE_REGEX = Regex("</head\\s*>", RegexOption.IGNORE_CASE)
        private val HEAD_COMMENT_REGEX = Regex("<!--.*?-->", RegexOption.DOT_MATCHES_ALL)
        private val SCRIPT_STYLE_REGEX = Regex("<(script|style)\\b[^>]*>.*?</\\1\\s*>",
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        private val META_TAG_REGEX = Regex("<meta\\b([^>]*)>", RegexOption.IGNORE_CASE)
        private val ATTR_REGEX = Regex("([A-Za-z_:][A-Za-z0-9_.:-]*)\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'=<>`]+))")

        private fun parseCanonicalHttpsOrigin(origin: String): okhttp3.HttpUrl {
            require(origin.none { it.isWhitespace() || it.isISOControl() || it == '\\' }) {
                "Origin contains illegal characters."
            }
            val parsed = origin.toHttpUrl()
            require(parsed.scheme == "https") { "Pinned transport requires an https:// origin." }
            require(parsed.username.isEmpty() && parsed.password.isEmpty()) {
                "Origin must not contain credentials."
            }
            require(parsed.encodedPath == "/" && parsed.encodedQuery == null && parsed.fragment == null) {
                "Origin must not contain a path, query, or fragment."
            }
            val defaultPort = if (parsed.port == 443) "" else ":${parsed.port}"
            val hostPart = if (parsed.host.contains(':')) "[${parsed.host}]" else parsed.host
            require("https://$hostPart$defaultPort" == origin) {
                "Origin must be canonical lowercase without default port or trailing slash."
            }
            return parsed
        }

        internal fun decodeCanonicalSpkiFingerprint(fingerprint: String): ByteArray {
            require(FINGERPRINT_REGEX.matches(fingerprint)) {
                "Fingerprint must match sha256:<43 base64url characters>."
            }
            val token = fingerprint.removePrefix(FINGERPRINT_PREFIX)
            val decoder = Base64.getUrlDecoder()
            val decoded = decoder.decode(token)
            require(decoded.size == 32) { "Fingerprint must decode to 32 bytes." }
            val reencoded = Base64.getUrlEncoder().withoutPadding().encodeToString(decoded)
            require(reencoded == token) { "Fingerprint base64url encoding is non-canonical." }
            return decoded
        }

        internal fun validateRawCredential(credential: String): String {
            require(credential.isNotEmpty() && credential.length <= MAX_CREDENTIAL_LENGTH) {
                "Credential must be non-empty and at most $MAX_CREDENTIAL_LENGTH characters."
            }
            for (ch in credential) {
                val code = ch.code
                require(code in 0x21..0x7E) { "Credential contains invalid characters." }
                require(ch != ';' && ch != ',' && ch != '"' && ch != '\\') {
                    "Credential contains cookie separator characters."
                }
            }
            return credential
        }

        private fun sameOrigin(a: okhttp3.HttpUrl, b: okhttp3.HttpUrl): Boolean =
            a.scheme == b.scheme && a.host.equals(b.host, ignoreCase = true) && a.port == b.port

        private fun parseRetryAfter(header: String?): Int? =
            header?.trim()?.toIntOrNull()?.takeIf { it >= 0 }

        private fun isHtmlContentType(header: String?): Boolean {
            val mime = header?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT) ?: return false
            return mime == "text/html" || mime == "application/xhtml+xml"
        }

        internal fun readBoundedUtf8Body(response: Response, maximum: Int = MAX_BOOTSTRAP_BYTES): String? {
            val body = response.body ?: return null
            val declaredLength = body.contentLength()
            if (declaredLength > maximum) return null
            body.byteStream().use { input ->
                val buffer = ByteArray(8192)
                val out = java.io.ByteArrayOutputStream()
                while (true) {
                    val read = input.read(buffer)
                    if (read == -1) break
                    if (out.size() + read > maximum) return null
                    out.write(buffer, 0, read)
                }
                val decoder = Charsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                return try {
                    decoder.decode(ByteBuffer.wrap(out.toByteArray())).toString()
                } catch (_: CharacterCodingException) {
                    null
                }
            }
        }

        internal fun hasPinnedTransportMarker(html: String): Boolean {
            val headOpen = HEAD_OPEN_REGEX.find(html) ?: return false
            val headStart = headOpen.range.last + 1
            val headClose = HEAD_CLOSE_REGEX.find(html, startIndex = headStart) ?: return false
            val head = html.substring(headStart, headClose.range.first)
            val markup = SCRIPT_STYLE_REGEX.replace(HEAD_COMMENT_REGEX.replace(head, ""), "")
            for (meta in META_TAG_REGEX.findAll(markup)) {
                val attrs = meta.groupValues[1]
                var nameValue: String? = null
                var contentValue: String? = null
                for (attr in ATTR_REGEX.findAll(attrs)) {
                    val key = attr.groupValues[1].lowercase(Locale.ROOT)
                    val value = attr.groupValues[2].ifEmpty { attr.groupValues[3] }.ifEmpty { attr.groupValues[4] }
                    when (key) {
                        "name" -> nameValue = value
                        "content" -> contentValue = value
                    }
                }
                if (nameValue == "omp-android-pinned-transport" && contentValue == "1") return true
            }
            return false
        }

        private fun mapTransportFailure(error: Throwable): PinnedSignInResult.Failed {
            var current: Throwable? = error
            while (current != null) {
                if (current is PinnedCertificateMismatchException) {
                    return PinnedSignInResult.Failed.CertificateMismatch
                }
                current = current.cause
            }
            return PinnedSignInResult.Failed.Network
        }
    }
}
