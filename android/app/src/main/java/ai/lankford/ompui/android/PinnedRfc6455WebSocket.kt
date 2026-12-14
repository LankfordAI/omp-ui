package ai.lankford.ompui.android

import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.BufferedSink
import okio.BufferedSource
import okio.ByteString
import okio.ByteString.Companion.toByteString
import okio.buffer
import okio.sink
import okio.source
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.ArrayDeque
import java.util.Base64
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLSocket

/**
 * RFC6455 WebSocket over a pinned TLS [SSLSocket] (HTTP/1.1 upgrade).
 *
 * Compared to OkHttp 4.12's `RealWebSocket`:
 * - Fragments outbound messages above [FRAGMENT_SIZE_BYTES] while keeping a single RFC6455
 *   application message up to [MAX_MESSAGE_BYTES] (64 MiB), avoiding RealWebSocket's 16 MiB
 *   hard rejection on single sends.
 * - Bounds outstanding queued outbound writes separately ([MAX_QUEUED_BYTES]).
 * - Enforces [MAX_MESSAGE_BYTES] on inbound frames before reading/buffering full frames.
 * - Bounds the closing handshake with [CLOSE_DRAIN_TIMEOUT_MS] and cancels stalled upgrades
 *   promptly on [cancel] / [close].
 */
internal class PinnedRfc6455WebSocket private constructor(
    private val request: Request,
    private val listener: WebSocketListener,
    private val maxMessageBytes: Long = MAX_MESSAGE_BYTES,
    private val maxQueuedBytes: Long = MAX_QUEUED_BYTES,
    private val maxQueuedEntries: Int = MAX_QUEUED_ENTRIES,
    private val fragmentSizeBytes: Int = FRAGMENT_SIZE_BYTES,
    private val closeDrainTimeoutMs: Long = CLOSE_DRAIN_TIMEOUT_MS,
) : WebSocket {

    private sealed interface OutboundFrame {
        val queuedBytes: Long
        val queuedEntries: Int

        class Data(
            val opcode: Int,
            val payload: ByteArray,
            val offset: Int,
            val length: Int,
            override val queuedBytes: Long,
            override val queuedEntries: Int,
        ) : OutboundFrame

        class Control(
            val opcode: Int,
            val payload: ByteArray,
            override val queuedBytes: Long = 0L,
            override val queuedEntries: Int = 0,
        ) : OutboundFrame
    }

    private class DirectByteArrayOutputStream(initialCapacity: Int) : ByteArrayOutputStream(initialCapacity) {
        fun rawBuffer(): ByteArray = buf
        fun rawCount(): Int = count
    }

    private val lock = Any()
    private val queue = ArrayDeque<OutboundFrame>()
    private val random = SecureRandom()
    private val closedOrFailed = AtomicBoolean(false)

    @Volatile
    private var socket: Socket? = null
    private var sink: BufferedSink? = null
    private var source: BufferedSource? = null
    private var connectThread: Thread? = null
    private var writerThread: Thread? = null

    private var opened = false
    private var queuedBytes = 0L
    private var queuedEntries = 0
    private var pendingPong: ByteArray? = null
    private var pendingClose: ByteArray? = null
    private var enqueuedClose = false
    private var sentClose = false
    private var receivedClose = false
    private var receivedCloseCode = 1005
    private var receivedCloseReason = ""
    private var closed = false
    private var failed = false
    private var canceled = false
    private var drainTimer: ScheduledExecutorService? = null
    private var readerDone = false
    private var writerStarted = false
    private var writerDone = false
    private var onTerminateCallback: (() -> Unit)? = null
    private var terminated = false

    override fun request(): Request = request

    override fun queueSize(): Long = synchronized(lock) { queuedBytes }

    override fun send(text: String): Boolean {
        val bytes = text.toByteArray(Charsets.UTF_8)
        return enqueueMessage(OPCODE_TEXT, bytes)
    }

    override fun send(bytes: ByteString): Boolean {
        return enqueueMessage(OPCODE_BINARY, bytes.toByteArray())
    }

    private fun enqueueMessage(opcode: Int, bytes: ByteArray): Boolean {
        val size = bytes.size.toLong()
        if (size > maxMessageBytes) return false
        synchronized(lock) {
            if (failed || canceled || closed || enqueuedClose) return false
            if (queuedEntries >= maxQueuedEntries) return false
            if (queuedBytes + size > maxQueuedBytes) return false
            if (bytes.size <= fragmentSizeBytes) {
                queue.addLast(OutboundFrame.Data(opcode, bytes, 0, bytes.size, size, 1))
            } else {
                var offset = 0
                var first = true
                while (offset < bytes.size) {
                    val chunkLen = minOf(fragmentSizeBytes, bytes.size - offset)
                    val frameOpcode = if (first) opcode else OPCODE_CONTINUATION
                    val isLast = offset + chunkLen >= bytes.size
                    val charge = if (isLast) size else 0L
                    val entryCharge = if (isLast) 1 else 0
                    queue.addLast(OutboundFrame.Data(frameOpcode, bytes, offset, chunkLen, charge, entryCharge))
                    offset += chunkLen
                    first = false
                }
            }
            queuedBytes += size
            queuedEntries += 1
            (lock as Object).notifyAll()
            return true
        }
    }

    override fun close(code: Int, reason: String?): Boolean {
        require(code in 1000..4999 && code != 1004 && code != 1005 && code != 1006 && code != 1015) {
            "Invalid WebSocket close code: $code"
        }
        val reasonBytes = reason?.toByteArray(Charsets.UTF_8) ?: EMPTY_BYTES
        require(reasonBytes.size <= 123) { "Close reason too long." }
        val payload = ByteArray(2 + reasonBytes.size)
        payload[0] = (code ushr 8).toByte()
        payload[1] = code.toByte()
        reasonBytes.copyInto(payload, 2)
        val upgradeNotYetOpen: Boolean
        synchronized(lock) {
            if (failed || canceled || closed || enqueuedClose) return false
            enqueuedClose = true
            upgradeNotYetOpen = !opened
            if (!upgradeNotYetOpen) {
                pendingClose = payload
                (lock as Object).notifyAll()
                scheduleCloseDrainLocked()
            }
        }
        if (upgradeNotYetOpen) {
            cancel()
            return true
        }
        return true
    }

    override fun cancel() {
        val activeSocket: Socket?
        val pendingConnect: Thread?
        val pendingWriter: Thread?
        synchronized(lock) {
            if (canceled) return
            canceled = true
            failed = true
            clearQueueLocked()
            activeSocket = socket
            pendingConnect = connectThread
            pendingWriter = writerThread
            drainTimer?.shutdownNow()
            drainTimer = null
            (lock as Object).notifyAll()
        }
        pendingConnect?.interrupt()
        pendingWriter?.interrupt()
        if (activeSocket != null) {
            Thread({ runCatching { activeSocket.close() } }, "pinned-ws-cancel-${request.url.encodedPath}")
                .apply { isDaemon = true }.start()
        }
        if (closedOrFailed.compareAndSet(false, true)) {
            listener.onFailure(this, IOException("canceled"), null)
        }
        maybeCompleteTermination()
    }

    private fun startConnect(
        sslContext: SSLContext,
        hostnameVerifier: HostnameVerifier,
        connectTimeoutMs: Int,
        readTimeoutMs: Int,
        onTerminate: () -> Unit,
    ) {
        val worker = Thread({
            connectAndRead(sslContext, hostnameVerifier, connectTimeoutMs, readTimeoutMs)
        }, "pinned-ws-reader-${request.url.encodedPath}").apply { isDaemon = true }
        synchronized(lock) {
            onTerminateCallback = onTerminate
            if (canceled || failed) {
                readerDone = true
                maybeCompleteTerminationLocked()?.invoke()
                return
            }
            connectThread = worker
        }
        worker.start()
    }

    private fun connectAndRead(
        sslContext: SSLContext,
        hostnameVerifier: HostnameVerifier,
        connectTimeoutMs: Int,
        readTimeoutMs: Int,
    ) {
        var upgradeResponse: Response? = null
        try {
            val url = request.url
            val plain = Socket()
            synchronized(lock) {
                if (canceled || failed) {
                    runCatching { plain.close() }
                    return
                }
                socket = plain
            }
            val tlsSocket = try {
                plain.connect(InetSocketAddress(url.host, url.port), connectTimeoutMs)
                plain.soTimeout = readTimeoutMs
                (sslContext.socketFactory.createSocket(plain, url.host, url.port, true) as SSLSocket).apply {
                    useClientMode = true
                    soTimeout = readTimeoutMs
                }
            } catch (t: Throwable) {
                runCatching { plain.close() }
                throw t
            }
            synchronized(lock) {
                if (canceled || failed) {
                    runCatching { tlsSocket.close() }
                    return
                }
                socket = tlsSocket
            }

            tlsSocket.startHandshake()
            if (!hostnameVerifier.verify(url.host, tlsSocket.session)) {
                throw PinnedCertificateMismatchException("Server hostname verification failed.")
            }

            val wsSink = tlsSocket.outputStream.sink().buffer()
            val wsSource = tlsSocket.inputStream.source().buffer()
            synchronized(lock) {
                if (canceled || failed) {
                    runCatching { tlsSocket.close() }
                    return
                }
                sink = wsSink
                source = wsSource
            }

            val keyBytes = ByteArray(16)
            random.nextBytes(keyBytes)
            val secKey = Base64.getEncoder().encodeToString(keyBytes)
            val pathAndQuery = buildPathAndQuery(url)
            val hostHeader = formatHostAuthority(url)

            wsSink.writeUtf8("GET $pathAndQuery HTTP/1.1\r\n")
            wsSink.writeUtf8("Host: $hostHeader\r\n")
            wsSink.writeUtf8("Upgrade: websocket\r\n")
            wsSink.writeUtf8("Connection: Upgrade\r\n")
            wsSink.writeUtf8("Sec-WebSocket-Key: $secKey\r\n")
            wsSink.writeUtf8("Sec-WebSocket-Version: 13\r\n")
            for (i in 0 until request.headers.size) {
                val name = request.headers.name(i)
                if (name.equals("Host", true) ||
                    name.equals("Upgrade", true) ||
                    name.equals("Connection", true) ||
                    name.equals("Sec-WebSocket-Key", true) ||
                    name.equals("Sec-WebSocket-Version", true)
                ) continue
                wsSink.writeUtf8("$name: ${request.headers.value(i)}\r\n")
            }
            wsSink.writeUtf8("\r\n")
            wsSink.flush()

            val response = readHandshakeResponse(wsSource, request)
            upgradeResponse = response
            if (response.code != 101) {
                val error = if (response.code == 401) {
                    IOException("Unauthorized WebSocket upgrade (401)")
                } else {
                    IOException("Expected HTTP 101 response but was '${response.code} ${response.message}'")
                }
                failWebSocket(error, response)
                return
            }
            val upgradeHeader = response.header("Upgrade")
            if (!"websocket".equals(upgradeHeader, ignoreCase = true)) {
                failWebSocket(IOException("Expected 'Upgrade: websocket' header"), response)
                return
            }
            val connectionHeader = response.header("Connection")
            if (connectionHeader == null || !connectionHeader.split(',').any { it.trim().equals("Upgrade", ignoreCase = true) }) {
                failWebSocket(IOException("Expected 'Connection: Upgrade' header"), response)
                return
            }
            val accept = response.header("Sec-WebSocket-Accept")
            val expectedAccept = computeAccept(secKey)
            if (accept != expectedAccept) {
                failWebSocket(IOException("Invalid Sec-WebSocket-Accept header"), response)
                return
            }

            // Once upgraded, WebSocket read waits for server frames indefinitely unless closed/canceled.
            tlsSocket.soTimeout = 0

            val abortBeforeOpen: Boolean
            synchronized(lock) {
                abortBeforeOpen = canceled || failed || enqueuedClose
                if (!abortBeforeOpen) opened = true
            }
            if (abortBeforeOpen) {
                runCatching { tlsSocket.close() }
                return
            }

            val writer = Thread({ runWriter() }, "pinned-ws-writer-${url.encodedPath}").apply { isDaemon = true }
            synchronized(lock) {
                if (canceled || failed || closed || enqueuedClose) {
                    runCatching { tlsSocket.close() }
                    return
                }
                writerStarted = true
                writerThread = writer
            }
            writer.start()

            listener.onOpen(this, response)
            runReader(wsSource)
        } catch (t: Throwable) {
            failWebSocket(t, upgradeResponse)
        } finally {
            synchronized(lock) {
                readerDone = true
                connectThread = null
            }
            maybeCompleteTermination()
        }
    }

    private fun readHandshakeResponse(wsSource: BufferedSource, request: Request): Response {
        val statusLine = wsSource.readUtf8LineStrict(MAX_HEADER_LINE_BYTES)
        val firstSpace = statusLine.indexOf(' ')
        if (firstSpace < 0 || !statusLine.startsWith("HTTP/1.")) {
            throw IOException("Malformed HTTP status line: $statusLine")
        }
        val secondSpace = statusLine.indexOf(' ', firstSpace + 1)
        val codeStr = if (secondSpace < 0) statusLine.substring(firstSpace + 1) else statusLine.substring(firstSpace + 1, secondSpace)
        val code = codeStr.toIntOrNull() ?: throw IOException("Invalid HTTP status code: $statusLine")
        val message = if (secondSpace < 0) "" else statusLine.substring(secondSpace + 1)

        val headersBuilder = Headers.Builder()
        var headerCount = 0
        while (true) {
            val line = wsSource.readUtf8LineStrict(MAX_HEADER_LINE_BYTES)
            if (line.isEmpty()) break
            if (++headerCount > 128) throw IOException("Too many HTTP response headers")
            val colon = line.indexOf(':')
            if (colon <= 0) throw IOException("Malformed HTTP header line")
            val name = line.substring(0, colon).trim()
            val value = line.substring(colon + 1).trim()
            headersBuilder.addUnsafeNonAscii(name, value)
        }

        return Response.Builder()
            .request(request)
            .protocol(okhttp3.Protocol.HTTP_1_1)
            .code(code)
            .message(message)
            .headers(headersBuilder.build())
            .build()
    }

    private fun buildPathAndQuery(url: HttpUrl): String {
        val path = url.encodedPath
        val query = url.encodedQuery
        return if (query == null) path else "$path?$query"
    }

    private fun formatHostAuthority(url: HttpUrl): String {
        val host = if (url.host.contains(':') && !url.host.startsWith("[")) "[${url.host}]" else url.host
        return if (url.port == 443) host else "$host:${url.port}"
    }

    private fun computeAccept(secKey: String): String {
        val sha1 = MessageDigest.getInstance("SHA-1")
            .digest((secKey + WS_GUID).toByteArray(Charsets.ISO_8859_1))
        return Base64.getEncoder().encodeToString(sha1)
    }

    private fun scheduleCloseDrainLocked() {
        if (drainTimer != null || closed || (receivedClose && sentClose) || failed || canceled) return
        val scheduler = Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "pinned-ws-close-drain").apply { isDaemon = true }
        }
        drainTimer = scheduler
        scheduler.schedule({
            val shouldCancel = synchronized(lock) { !closed && !(receivedClose && sentClose) && !failed && !canceled }
            if (shouldCancel) {
                failWebSocket(IOException("Timed out waiting for WebSocket close handshake"), null)
            }
        }, closeDrainTimeoutMs, TimeUnit.MILLISECONDS)
    }

    private fun enqueuePong(payload: ByteArray) {
        synchronized(lock) {
            if (failed || canceled || closed || sentClose) return
            // Coalesce pending PONGs to at most one latest payload so pings cannot grow the queue.
            pendingPong = payload
            (lock as Object).notifyAll()
        }
    }

    private fun runWriter() {
        val maskKey = ByteArray(4)
        try {
            while (true) {
                val frame: OutboundFrame
                val fin: Boolean
                val activeSink: BufferedSink
                synchronized(lock) {
                    while (pendingPong == null && queue.isEmpty() && pendingClose == null && !failed && !canceled && !closed) {
                        (lock as Object).wait()
                    }
                    if (failed || canceled || closed) return
                    val pong = pendingPong
                    if (pong != null) {
                        pendingPong = null
                        frame = OutboundFrame.Control(OPCODE_PONG, pong)
                        fin = true
                    } else if (pendingClose != null && (receivedClose || queue.isEmpty())) {
                        val closePayload = pendingClose ?: return
                        pendingClose = null
                        // RFC6455 allows CLOSE between fragments; once peer closed, discard unsent data.
                        if (receivedClose) {
                            queue.clear()
                            queuedBytes = 0L
                            queuedEntries = 0
                        }
                        frame = OutboundFrame.Control(OPCODE_CLOSE, closePayload)
                        fin = true
                    } else if (queue.isNotEmpty()) {
                        frame = queue.removeFirst()
                        fin = when (frame) {
                            is OutboundFrame.Control -> true
                            is OutboundFrame.Data -> {
                                val next = queue.peekFirst()
                                !(next is OutboundFrame.Data && next.opcode == OPCODE_CONTINUATION)
                            }
                        }
                    } else {
                        val closePayload = pendingClose ?: return
                        pendingClose = null
                        frame = OutboundFrame.Control(OPCODE_CLOSE, closePayload)
                        fin = true
                    }
                    activeSink = sink ?: return
                }

                when (frame) {
                    is OutboundFrame.Control -> {
                        writeFrame(activeSink, fin = true, opcode = frame.opcode, payload = frame.payload, offset = 0, length = frame.payload.size, maskKey = maskKey)
                        activeSink.flush()
                        if (frame.opcode == OPCODE_CLOSE) {
                            val bothClosed: Boolean
                            synchronized(lock) {
                                sentClose = true
                                bothClosed = receivedClose
                                if (bothClosed) {
                                    markCleanClosedLocked()
                                }
                            }
                            if (bothClosed) {
                                closeQuietly()
                                notifyClosedOnce(receivedCloseCode, receivedCloseReason)
                                return
                            }
                            // After sending CLOSE, RFC6455 forbids sending further frames; writer can finish.
                            return
                        }
                    }
                    is OutboundFrame.Data -> {
                        writeFrame(activeSink, fin = fin, opcode = frame.opcode, payload = frame.payload, offset = frame.offset, length = frame.length, maskKey = maskKey)
                        activeSink.flush()
                        synchronized(lock) {
                            queuedBytes -= frame.queuedBytes
                            queuedEntries -= frame.queuedEntries
                        }
                    }
                }
            }
        } catch (t: Throwable) {
            failWebSocket(t, null)
        } finally {
            synchronized(lock) {
                writerDone = true
                writerThread = null
            }
            maybeCompleteTermination()
        }
    }

    private fun runReader(activeSource: BufferedSource) {
        var fragmentedOpcode = 0
        var messageBuffer: DirectByteArrayOutputStream? = null
        var messageBytes = 0L

        while (true) {
            val b0 = activeSource.readByte().toInt() and 0xff
            val b1 = activeSource.readByte().toInt() and 0xff

            val fin = (b0 and 0x80) != 0
            val rsv = b0 and 0x70
            if (rsv != 0) throw IOException("Unsupported WebSocket RSV bits: $rsv")
            val opcode = b0 and 0x0f
            val masked = (b1 and 0x80) != 0
            if (masked) throw IOException("Server sent masked WebSocket frame")

            var payloadLength = (b1 and 0x7f).toLong()
            if (payloadLength == 126L) {
                payloadLength = (activeSource.readShort().toInt() and 0xffff).toLong()
            } else if (payloadLength == 127L) {
                payloadLength = activeSource.readLong()
                if (payloadLength < 0) throw IOException("Negative 64-bit WebSocket payload length")
            }

            if (opcode >= 0x08) {
                if (!fin) throw IOException("Control frame must not be fragmented")
                if (payloadLength > 125L) throw IOException("Control frame payload exceeds 125 bytes")
                val controlPayload = activeSource.readByteArray(payloadLength)
                when (opcode) {
                    OPCODE_PING -> enqueuePong(controlPayload)
                    OPCODE_PONG -> Unit
                    OPCODE_CLOSE -> {
                        val closeCode: Int
                        val closeReason: String
                        if (controlPayload.isEmpty()) {
                            closeCode = 1005
                            closeReason = ""
                        } else if (controlPayload.size == 1) {
                            throw IOException("Invalid close payload length 1")
                        } else {
                            closeCode = ((controlPayload[0].toInt() and 0xff) shl 8) or (controlPayload[1].toInt() and 0xff)
                            if (closeCode !in 1000..4999 || closeCode == 1004 || closeCode == 1005 || closeCode == 1006 || closeCode == 1015) {
                                throw IOException("Invalid close code: $closeCode")
                            }
                            closeReason = decodeStrictUtf8(controlPayload, 2, controlPayload.size - 2)
                                ?: throw IOException("Invalid UTF-8 in close reason")
                        }
                        val alreadySentClose: Boolean
                        synchronized(lock) {
                            receivedClose = true
                            receivedCloseCode = closeCode
                            receivedCloseReason = closeReason
                            alreadySentClose = sentClose
                            if (alreadySentClose) {
                                markCleanClosedLocked()
                            } else {
                                drainTimer?.shutdownNow()
                                drainTimer = null
                                (lock as Object).notifyAll()
                            }
                        }
                        listener.onClosing(this, closeCode, closeReason)
                        if (alreadySentClose) {
                            closeQuietly()
                            notifyClosedOnce(closeCode, closeReason)
                        } else {
                            synchronized(lock) {
                                if (!closed) scheduleCloseDrainLocked()
                            }
                        }
                        return
                    }
                    else -> throw IOException("Unknown control opcode: $opcode")
                }
                continue
            }

            val effectiveOpcode: Int
            if (opcode == OPCODE_CONTINUATION) {
                if (fragmentedOpcode == 0) throw IOException("Unexpected continuation frame")
                effectiveOpcode = fragmentedOpcode
            } else if (opcode == OPCODE_TEXT || opcode == OPCODE_BINARY) {
                if (fragmentedOpcode != 0) throw IOException("Expected continuation frame")
                effectiveOpcode = opcode
                if (!fin) {
                    fragmentedOpcode = opcode
                }
            } else {
                throw IOException("Unknown data opcode: $opcode")
            }

            if (payloadLength < 0 || payloadLength > maxMessageBytes || messageBytes + payloadLength > maxMessageBytes) {
                throw IOException("Inbound WebSocket message exceeds $maxMessageBytes bytes")
            }
            messageBytes += payloadLength

            if (fin && messageBuffer == null) {
                val payload = activeSource.readByteArray(payloadLength)
                dispatchDataMessage(effectiveOpcode, payload, payload.size)
                messageBytes = 0L
            } else {
                val out = messageBuffer ?: DirectByteArrayOutputStream(minOf(payloadLength, 64L * 1024L).toInt()).also {
                    messageBuffer = it
                }
                readInto(activeSource, payloadLength, out)
                if (fin) {
                    val raw = out.rawBuffer()
                    val len = out.rawCount()
                    messageBuffer = null
                    fragmentedOpcode = 0
                    messageBytes = 0L
                    dispatchDataMessage(effectiveOpcode, raw, len)
                }
            }
        }
    }

    private fun dispatchDataMessage(opcode: Int, bytes: ByteArray, length: Int) {
        if (synchronized(lock) { canceled || failed }) return
        if (opcode == OPCODE_TEXT) {
            val text = decodeStrictUtf8(bytes, 0, length) ?: throw IOException("Invalid UTF-8 in text frame")
            listener.onMessage(this, text)
        } else {
            listener.onMessage(this, bytes.toByteString(0, length))
        }
    }

    private fun writeFrame(
        out: BufferedSink,
        fin: Boolean,
        opcode: Int,
        payload: ByteArray,
        offset: Int,
        length: Int,
        maskKey: ByteArray,
    ) {
        random.nextBytes(maskKey)
        val b0 = (if (fin) 0x80 else 0) or (opcode and 0x0f)
        out.writeByte(b0)
        when {
            length <= 125 -> out.writeByte(0x80 or length)
            length <= 65535 -> {
                out.writeByte(0x80 or 126)
                out.writeShort(length)
            }
            else -> {
                out.writeByte(0x80 or 127)
                out.writeLong(length.toLong())
            }
        }
        out.write(maskKey)
        if (length > 0) {
            val masked = ByteArray(minOf(length, 32 * 1024))
            var pos = 0
            while (pos < length) {
                val chunk = minOf(masked.size, length - pos)
                for (i in 0 until chunk) {
                    masked[i] = (payload[offset + pos + i].toInt() xor maskKey[(pos + i) and 3].toInt()).toByte()
                }
                out.write(masked, 0, chunk)
                pos += chunk
            }
        }
    }

    private fun readInto(source: BufferedSource, count: Long, out: ByteArrayOutputStream) {
        var remaining = count
        val scratch = ByteArray(minOf(remaining, 32L * 1024L).toInt())
        while (remaining > 0L) {
            val want = minOf(scratch.size.toLong(), remaining).toInt()
            val read = source.read(scratch, 0, want)
            if (read == -1) throw EOFException("Truncated WebSocket frame")
            out.write(scratch, 0, read)
            remaining -= read
        }
    }

    private fun decodeStrictUtf8(bytes: ByteArray, offset: Int, length: Int): String? {
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return try {
            decoder.decode(ByteBuffer.wrap(bytes, offset, length)).toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private fun clearQueueLocked() {
        queue.clear()
        queuedBytes = 0L
        queuedEntries = 0
        pendingPong = null
        pendingClose = null
    }

    private fun markCleanClosedLocked() {
        closed = true
        clearQueueLocked()
        drainTimer?.shutdownNow()
        drainTimer = null
        (lock as Object).notifyAll()
    }

    private fun closeQuietly() {
        val activeSocket: Socket?
        synchronized(lock) {
            drainTimer?.shutdownNow()
            drainTimer = null
            activeSocket = socket
            socket = null
            sink = null
            source = null
            (lock as Object).notifyAll()
        }
        runCatching { activeSocket?.close() }
    }

    private fun notifyClosedOnce(code: Int, reason: String) {
        if (closedOrFailed.compareAndSet(false, true)) {
            listener.onClosed(this, code, reason)
        }
    }

    private fun failWebSocket(t: Throwable, response: Response?) {
        val activeSocket: Socket?
        synchronized(lock) {
            if (closed) return
            if (failed && closedOrFailed.get()) return
            failed = true
            clearQueueLocked()
            drainTimer?.shutdownNow()
            drainTimer = null
            activeSocket = socket
            socket = null
            sink = null
            source = null
            (lock as Object).notifyAll()
        }
        runCatching { activeSocket?.close() }
        if (closedOrFailed.compareAndSet(false, true)) {
            listener.onFailure(this, t, response)
        }
    }

    private fun maybeCompleteTermination() {
        val callback = synchronized(lock) { maybeCompleteTerminationLocked() }
        callback?.invoke()
    }

    private fun maybeCompleteTerminationLocked(): (() -> Unit)? {
        if (terminated) return null
        val workersFinished = readerDone && (!writerStarted || writerDone)
        if (!workersFinished) return null
        terminated = true
        clearQueueLocked()
        drainTimer?.shutdownNow()
        drainTimer = null
        socket = null
        sink = null
        source = null
        val cb = onTerminateCallback
        onTerminateCallback = null
        return cb
    }

    companion object {
        private const val OPCODE_CONTINUATION = 0x0
        private const val OPCODE_TEXT = 0x1
        private const val OPCODE_BINARY = 0x2
        private const val OPCODE_CLOSE = 0x8
        private const val OPCODE_PING = 0x9
        private const val OPCODE_PONG = 0xA

        private const val FRAGMENT_SIZE_BYTES = 1024 * 1024 // 1 MiB fragments
        private const val MAX_MESSAGE_BYTES = 64L * 1024 * 1024
        private const val MAX_QUEUED_BYTES = 64L * 1024 * 1024
        private const val MAX_QUEUED_ENTRIES = 1024
        private const val CLOSE_DRAIN_TIMEOUT_MS = 10_000L
        private const val MAX_HEADER_LINE_BYTES = 16L * 1024L
        private val EMPTY_BYTES = ByteArray(0)
        private const val WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

        fun connect(
            request: Request,
            sslContext: SSLContext,
            hostnameVerifier: HostnameVerifier,
            listener: WebSocketListener,
            connectTimeoutMs: Int = 15_000,
            readTimeoutMs: Int = 30_000,
            maxMessageBytes: Long = MAX_MESSAGE_BYTES,
            maxQueuedBytes: Long = MAX_QUEUED_BYTES,
            maxQueuedEntries: Int = MAX_QUEUED_ENTRIES,
            fragmentSizeBytes: Int = FRAGMENT_SIZE_BYTES,
            closeDrainTimeoutMs: Long = CLOSE_DRAIN_TIMEOUT_MS,
            onTerminate: () -> Unit = {},
        ): WebSocket {
            val ws = PinnedRfc6455WebSocket(
                request = request,
                listener = listener,
                maxMessageBytes = maxMessageBytes,
                maxQueuedBytes = maxQueuedBytes,
                maxQueuedEntries = maxQueuedEntries,
                fragmentSizeBytes = fragmentSizeBytes,
                closeDrainTimeoutMs = closeDrainTimeoutMs,
            )
            ws.startConnect(sslContext, hostnameVerifier, connectTimeoutMs, readTimeoutMs, onTerminate)
            return ws
        }
    }
}
