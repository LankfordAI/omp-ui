package ai.lankford.ompui.android

import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.util.ArrayDeque

/**
 * The only document-to-native channel in a pinned host view. It names socket lanes, never URLs,
 * and fences both the document reply proxy and monotonically increasing renderer socket IDs.
 */
internal class PinnedSocketBridge(
    private val webView: WebView,
    private val viewOrigin: String,
    private val ownsView: () -> Boolean,
    private val transport: () -> PinnedHostTransport?,
    private val credential: () -> String?,
    private val onUnauthorized: () -> Unit,
    private val onTransportFailure: (Throwable) -> Unit,
) {
    private inner class LaneSocket(
        val id: Int,
        val lane: SocketLane,
        val proxy: JavaScriptReplyProxy,
        val generation: Long,
        @Volatile var socket: WebSocket? = null,
        @Volatile var open: Boolean = false,
        @Volatile var closed: Boolean = false,
    )

    private sealed class OutboundReply {
        abstract val id: Int
        abstract val lane: SocketLane
        abstract val proxy: JavaScriptReplyProxy
        abstract val generation: Long
        abstract val byteSize: Long

        class Open(
            override val id: Int,
            override val lane: SocketLane,
            override val proxy: JavaScriptReplyProxy,
            override val generation: Long,
        ) : OutboundReply() {
            override val byteSize: Long get() = 0L
        }

        class Text(
            override val id: Int,
            override val lane: SocketLane,
            override val proxy: JavaScriptReplyProxy,
            override val generation: Long,
            val text: String,
            override val byteSize: Long,
        ) : OutboundReply()

        class Binary(
            override val id: Int,
            override val lane: SocketLane,
            override val proxy: JavaScriptReplyProxy,
            override val generation: Long,
            val bytes: ByteString,
        ) : OutboundReply() {
            override val byteSize: Long get() = bytes.size.toLong()
        }

        class Error(
            override val id: Int,
            override val lane: SocketLane,
            override val proxy: JavaScriptReplyProxy,
            override val generation: Long,
        ) : OutboundReply() {
            override val byteSize: Long get() = 0L
        }

        class Close(
            override val id: Int,
            override val lane: SocketLane,
            override val proxy: JavaScriptReplyProxy,
            override val generation: Long,
            val code: Int,
        ) : OutboundReply() {
            override val byteSize: Long get() = 0L
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val backlogLock = Any()
    private val backlog = ArrayDeque<OutboundReply>()
    private var backlogBytes = 0L
    private var drainScheduled = false
    @Volatile private var documentGeneration = 0L

    private var replyProxy: JavaScriptReplyProxy? = null
    private var reliable: LaneSocket? = null
    private var frames: LaneSocket? = null
    private var maximumId = 0
    @Volatile private var closed = false

    private val drainRunnable = Runnable { drainBacklog() }

    private val listener = WebViewCompat.WebMessageListener { view, message, sourceOrigin, isMainFrame, proxy ->
        receive(view, message, sourceOrigin, isMainFrame, proxy)
    }

    fun install() {
        WebViewCompat.addWebMessageListener(webView, NAME, setOf(viewOrigin), listener)
    }

    private fun receive(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        proxy: JavaScriptReplyProxy,
    ) {
        if (closed || view !== webView || !ownsView() || !isMainFrame ||
            !HostPolicy.isTrusted(sourceOrigin.toString(), viewOrigin) ||
            !HostPolicy.isTrusted(view.url, viewOrigin)) return
        when (message.type) {
            WebMessageCompat.TYPE_ARRAY_BUFFER -> {
                receiveBinarySend(message.arrayBuffer, proxy)
                return
            }
            WebMessageCompat.TYPE_STRING -> {
                val value = message.data ?: return
                receiveControl(value, proxy)
            }
            else -> return
        }
    }

    private fun receiveBinarySend(frame: ByteArray, proxy: JavaScriptReplyProxy) {
        if (frame.size < 4) return
        val id = ((frame[0].toInt() and 0xff) shl 24) or
            ((frame[1].toInt() and 0xff) shl 16) or
            ((frame[2].toInt() and 0xff) shl 8) or
            (frame[3].toInt() and 0xff)
        if (id <= 0) return
        val record = find(id) ?: return
        if (record.proxy !== proxy || record.closed) return
        val payloadSize = (frame.size - 4).toLong()
        if (payloadSize > MAX_MESSAGE_BYTES) {
            failLaneAndResync(record)
            return
        }
        val text = decodeStrictUtf8(frame, 4, frame.size - 4)
        if (text == null) {
            failLaneAndResync(record)
            return
        }
        sendText(record, text, payloadSize)
    }

    private fun receiveControl(value: String, proxy: JavaScriptReplyProxy) {
        if (value.length > MAX_JSON_ENVELOPE_CHARS) {
            // Try to extract the socket id from the prefix so an oversized JSON send fails
            // explicitly rather than silently stranding its caller.
            extractIdPrefix(value)?.let { id ->
                val record = find(id)
                if (record != null && record.proxy === proxy && !record.closed) {
                    failLaneAndResync(record)
                }
            }
            return
        }
        val request = runCatching { JSONObject(value) }.getOrNull() ?: return
        val rawId = request.opt("id")
        val id = when (rawId) {
            is Int -> rawId
            is Long -> if (rawId in 1L..Int.MAX_VALUE.toLong()) rawId.toInt() else return
            else -> return
        }
        if (id <= 0) return
        when (request.opt("op") as? String) {
            "open" -> open(request, id, proxy)
            "send" -> send(request, id, proxy)
            "close" -> if (request.keys().asSequence().toSet() == setOf("op", "id")) close(id, proxy)
        }
    }

    private fun open(request: JSONObject, id: Int, proxy: JavaScriptReplyProxy) {
        if (id <= maximumId || request.keys().asSequence().toSet() != setOf("op", "id", "lane").let { keys ->
            if (request.has("key")) keys + "key" else keys
        }) return
        val currentProxy = replyProxy
        if (currentProxy == null) {
            replyProxy = proxy
            maximumId = 0
        } else if (currentProxy !== proxy) return
        maximumId = id
        val lane = when (request.opt("lane") as? String) {
            "reliable" -> SocketLane.RELIABLE
            "frames" -> SocketLane.FRAMES
            else -> return
        }
        val key = if (request.has("key")) request.optString("key") else null
        if ((lane == SocketLane.RELIABLE && key != null) ||
            (lane == SocketLane.FRAMES && (key == null || !FRAME_KEY.matches(key)))) return
        if (lane == SocketLane.FRAMES && (reliable?.proxy !== proxy || reliable?.open != true)) return
        val client = transport() ?: run {
            postImmediate(proxy, JSONObject().put("event", "error").put("id", id).toString())
            postImmediate(proxy, JSONObject().put("event", "close").put("id", id).put("code", 1006).toString())
            return
        }
        val secret = credential() ?: run {
            postImmediate(proxy, JSONObject().put("event", "error").put("id", id).toString())
            postImmediate(proxy, JSONObject().put("event", "close").put("id", id).put("code", 1006).toString())
            onUnauthorized()
            return
        }
        val previous = if (lane == SocketLane.RELIABLE) reliable else frames
        if (lane == SocketLane.RELIABLE) {
            reliable = null
            terminateLaneSocket(frames)
            frames = null
        } else {
            frames = null
        }
        terminateLaneSocket(previous)

        val generation = documentGeneration
        val record = LaneSocket(id, lane, proxy, generation)
        if (lane == SocketLane.RELIABLE) reliable = record else frames = record
        try {
            val socket = client.openSocket(lane, key, secret, SocketEvents(record))
            if (closed || replyProxy !== proxy || documentGeneration != generation || !ownsView() || record.closed) {
                terminateWebSocket(socket, wasOpen = false)
                if (find(id) === record) remove(id, lane)
            } else {
                record.socket = socket
            }
        } catch (_: Throwable) {
            if (find(id) === record) remove(id, lane)
            record.closed = true
            postImmediate(proxy, JSONObject().put("event", "error").put("id", id).toString())
            postImmediate(proxy, JSONObject().put("event", "close").put("id", id).put("code", 1006).toString())
        }
    }

    private fun send(request: JSONObject, id: Int, proxy: JavaScriptReplyProxy) {
        val record = find(id) ?: return
        if (record.proxy !== proxy || record.closed) return
        if (request.keys().asSequence().toSet() != setOf("op", "id", "text") ||
            request.optString("op") != "send") {
            failLaneAndResync(record)
            return
        }
        val text = request.opt("text") as? String
        if (text == null) {
            failLaneAndResync(record)
            return
        }
        val size = utf8ByteLength(text).toLong()
        if (size > MAX_MESSAGE_BYTES) {
            failLaneAndResync(record)
            return
        }
        sendText(record, text, size)
    }

    private fun sendText(record: LaneSocket, text: String, size: Long) {
        val socket = record.socket
        if (socket == null || !record.open) {
            failLaneAndResync(record)
            return
        }
        if (socket.queueSize() + size > MAX_OUTBOUND_QUEUE_BYTES || !socket.send(text)) {
            failLaneAndResync(record)
        }
    }

    private fun close(id: Int, proxy: JavaScriptReplyProxy) {
        val record = find(id) ?: return
        if (record.proxy !== proxy || record.closed) return
        record.closed = true
        remove(id, record.lane)
        if (record.lane == SocketLane.RELIABLE) {
            val dependent = frames
            frames = null
            terminateLaneSocket(dependent)
        }
        terminateWebSocket(record.socket, wasOpen = record.open)
    }

    private fun terminateLaneSocket(record: LaneSocket?) {
        if (record == null || record.closed) return
        record.closed = true
        terminateWebSocket(record.socket, wasOpen = record.open)
    }

    private fun terminateWebSocket(socket: WebSocket?, wasOpen: Boolean) {
        if (socket == null) return
        if (!wasOpen) {
            socket.cancel()
        } else if (!socket.close(1000, null)) {
            socket.cancel()
        }
    }

    private fun find(id: Int): LaneSocket? = when {
        reliable?.id == id -> reliable
        frames?.id == id -> frames
        else -> null
    }

    private fun remove(id: Int, lane: SocketLane): LaneSocket? {
        val record = find(id) ?: return null
        if (record.lane != lane) return null
        if (lane == SocketLane.RELIABLE) reliable = null else frames = null
        return record
    }

    private fun failLaneAndResync(record: LaneSocket) {
        if (record.closed) return
        record.closed = true
        remove(record.id, record.lane)
        record.socket?.cancel()
        if (record.lane == SocketLane.RELIABLE) {
            val dependent = frames
            frames = null
            if (dependent != null && !dependent.closed) {
                dependent.closed = true
                dependent.socket?.cancel()
                if (dependent.proxy === replyProxy) {
                    postImmediate(
                        dependent.proxy,
                        JSONObject().put("event", "close").put("id", dependent.id).put("code", 1006).toString(),
                    )
                }
            }
        }
        if (record.proxy === replyProxy) {
            postImmediate(record.proxy, JSONObject().put("event", "error").put("id", record.id).toString())
            postImmediate(record.proxy, JSONObject().put("event", "close").put("id", record.id).put("code", 1006).toString())
        }
    }

    private fun enqueueReply(reply: OutboundReply, forceBypassLimit: Boolean = false): Boolean {
        val accepted: Boolean
        var shouldSchedule = false
        synchronized(backlogLock) {
            if (closed || reply.generation != documentGeneration) return false
            val bytes = reply.byteSize
            if (!forceBypassLimit) {
                if (bytes > MAX_MESSAGE_BYTES ||
                    backlog.size >= MAX_BACKLOG_MESSAGES ||
                    backlogBytes + bytes > MAX_BACKLOG_BYTES
                ) {
                    accepted = false
                } else {
                    backlog.addLast(reply)
                    backlogBytes += bytes
                    accepted = true
                    if (!drainScheduled) {
                        drainScheduled = true
                        shouldSchedule = true
                    }
                }
            } else {
                backlog.addLast(reply)
                backlogBytes += bytes
                accepted = true
                if (!drainScheduled) {
                    drainScheduled = true
                    shouldSchedule = true
                }
            }
        }
        if (shouldSchedule) main.post(drainRunnable)
        return accepted
    }

    private fun drainBacklog() {
        while (true) {
            val item: OutboundReply
            synchronized(backlogLock) {
                if (closed) {
                    backlog.clear()
                    backlogBytes = 0L
                    drainScheduled = false
                    return
                }
                val next = backlog.pollFirst()
                if (next == null) {
                    drainScheduled = false
                    return
                }
                backlogBytes -= next.byteSize
                item = next
            }

            if (item.generation != documentGeneration || item.proxy !== replyProxy) continue
            val record = find(item.id)

            when (item) {
                is OutboundReply.Open -> {
                    if (record == null || record.closed || record.lane != item.lane || record.proxy !== item.proxy) continue
                    record.open = true
                    if (!postImmediate(item.proxy, JSONObject().put("event", "open").put("id", item.id).toString())) {
                        failLaneAndResync(record)
                    }
                }
                is OutboundReply.Text -> {
                    if (record == null || record.closed || record.lane != item.lane || record.proxy !== item.proxy) continue
                    val payload = JSONObject().put("event", "text").put("id", item.id).put("text", item.text).toString()
                    if (!postImmediate(item.proxy, payload)) {
                        failLaneAndResync(record)
                    }
                }
                is OutboundReply.Binary -> {
                    if (record == null || record.closed || record.lane != item.lane || record.proxy !== item.proxy) continue
                    val size = item.bytes.size
                    val message = ByteArray(size + 4)
                    val id = item.id
                    message[0] = (id ushr 24).toByte()
                    message[1] = (id ushr 16).toByte()
                    message[2] = (id ushr 8).toByte()
                    message[3] = id.toByte()
                    item.bytes.asByteBuffer().get(message, 4, size)
                    if (!postImmediate(item.proxy, message)) {
                        failLaneAndResync(record)
                    }
                }
                is OutboundReply.Error -> {
                    if (record != null && (record.lane != item.lane || record.proxy !== item.proxy)) continue
                    postImmediate(item.proxy, JSONObject().put("event", "error").put("id", item.id).toString())
                }
                is OutboundReply.Close -> {
                    if (record == null || record.closed || record.lane != item.lane || record.proxy !== item.proxy) continue
                    record.closed = true
                    remove(item.id, item.lane)
                    if (item.lane == SocketLane.RELIABLE) {
                        val dependent = frames
                        frames = null
                        if (dependent != null && !dependent.closed) {
                            dependent.closed = true
                            terminateWebSocket(dependent.socket, wasOpen = dependent.open)
                            if (dependent.proxy === replyProxy) {
                                postImmediate(
                                    dependent.proxy,
                                    JSONObject().put("event", "close").put("id", dependent.id).put("code", 1006).toString(),
                                )
                            }
                        }
                    }
                    postImmediate(item.proxy, JSONObject().put("event", "close").put("id", item.id).put("code", item.code).toString())
                }
            }
        }
    }

    private fun postImmediate(proxy: JavaScriptReplyProxy, value: String): Boolean {
        if (closed || proxy !== replyProxy || !ownsView()) return false
        return runCatching {
            proxy.postMessage(value)
            true
        }.getOrDefault(false)
    }

    private fun postImmediate(proxy: JavaScriptReplyProxy, value: ByteArray): Boolean {
        if (closed || proxy !== replyProxy || !ownsView()) return false
        return runCatching {
            proxy.postMessage(value)
            true
        }.getOrDefault(false)
    }

    /** Invalidates the old document before any request from its replacement is admitted. */
    fun resetDocument() {
        if (closed) return
        clearBacklogAndAdvanceGeneration()
        replyProxy = null
        maximumId = 0
        terminateLaneSocket(reliable)
        terminateLaneSocket(frames)
        reliable = null
        frames = null
    }

    /**
     * Revokes live lanes while keeping the WebView alive (for example when a 401 arrives while
     * a newer foreground pairing candidate owns the screen). Posts abnormal close to the page
     * before shutting down both native lanes and disabling further bridge use.
     */
    fun revoke() {
        if (closed) return
        val liveReliable = reliable
        val liveFrames = frames
        val currentProxy = replyProxy
        if (currentProxy != null) {
            if (liveFrames != null && !liveFrames.closed && liveFrames.proxy === currentProxy) {
                postImmediate(
                    currentProxy,
                    JSONObject().put("event", "close").put("id", liveFrames.id).put("code", 1006).toString(),
                )
            }
            if (liveReliable != null && !liveReliable.closed && liveReliable.proxy === currentProxy) {
                postImmediate(
                    currentProxy,
                    JSONObject().put("event", "close").put("id", liveReliable.id).put("code", 1006).toString(),
                )
            }
        }
        close(removeListener = true)
    }

    fun close(removeListener: Boolean = true) {
        if (closed) return
        closed = true
        clearBacklogAndAdvanceGeneration()
        main.removeCallbacks(drainRunnable)
        terminateLaneSocket(reliable)
        terminateLaneSocket(frames)
        reliable = null
        frames = null
        replyProxy = null
        if (removeListener) WebViewCompat.removeWebMessageListener(webView, NAME)
    }

    private fun clearBacklogAndAdvanceGeneration() {
        synchronized(backlogLock) {
            documentGeneration++
            backlog.clear()
            backlogBytes = 0L
            drainScheduled = false
        }
        main.removeCallbacks(drainRunnable)
    }

    private inner class SocketEvents(
        private val record: LaneSocket,
    ) : WebSocketListener() {
        private val id = record.id
        private val lane = record.lane
        private val proxy = record.proxy
        private val generation = record.generation

        @Volatile private var overflowing = false

        private fun isActive(webSocket: WebSocket): Boolean =
            !closed && !record.closed && !overflowing && documentGeneration == generation &&
                (record.socket == null || record.socket === webSocket)

        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (!isActive(webSocket)) {
                webSocket.cancel()
                return
            }
            enqueueReply(OutboundReply.Open(id, lane, proxy, generation), forceBypassLimit = true)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (!isActive(webSocket)) return
            val byteLen = utf8ByteLength(text).toLong()
            if (byteLen > MAX_MESSAGE_BYTES ||
                !enqueueReply(OutboundReply.Text(id, lane, proxy, generation, text, byteLen))
            ) {
                triggerOverflow(webSocket)
            }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (!isActive(webSocket)) return
            if (bytes.size.toLong() > MAX_MESSAGE_BYTES ||
                !enqueueReply(OutboundReply.Binary(id, lane, proxy, generation, bytes))
            ) {
                triggerOverflow(webSocket)
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            if (!isActive(webSocket)) {
                webSocket.cancel()
                return
            }
            // OkHttp uses 1005 as a sentinel for an empty close frame; never send 1005 on the wire.
            val replyCode = if (code == 1005) 1000 else code
            webSocket.close(replyCode, reason)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (!isActive(webSocket)) return
            enqueueReply(OutboundReply.Close(id, lane, proxy, generation, code), forceBypassLimit = true)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (!isActive(webSocket)) return
            enqueueReply(OutboundReply.Error(id, lane, proxy, generation), forceBypassLimit = true)
            enqueueReply(OutboundReply.Close(id, lane, proxy, generation, 1006), forceBypassLimit = true)
            if (lane == SocketLane.RELIABLE && response?.code == 401) {
                main.post {
                    if (!closed && documentGeneration == generation) onUnauthorized()
                }
            }
            if (hasCertificateMismatch(t)) {
                main.post {
                    if (!closed && documentGeneration == generation) onTransportFailure(t)
                }
            }
        }

        private fun triggerOverflow(webSocket: WebSocket) {
            if (overflowing) return
            overflowing = true
            // Drop pending queued messages for this overflowing lane so the error/close deliver cleanly.
            synchronized(backlogLock) {
                if (documentGeneration == generation && backlog.isNotEmpty()) {
                    val iterator = backlog.iterator()
                    while (iterator.hasNext()) {
                        val item = iterator.next()
                        if (item.generation == generation && item.id == id) {
                            backlogBytes -= item.byteSize
                            iterator.remove()
                        }
                    }
                }
            }
            webSocket.cancel()
            enqueueReply(OutboundReply.Error(id, lane, proxy, generation), forceBypassLimit = true)
            enqueueReply(OutboundReply.Close(id, lane, proxy, generation, 1006), forceBypassLimit = true)
        }
    }

    private fun decodeStrictUtf8(bytes: ByteArray, offset: Int, length: Int): String? {
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
            .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
        return try {
            decoder.decode(java.nio.ByteBuffer.wrap(bytes, offset, length)).toString()
        } catch (_: java.nio.charset.CharacterCodingException) {
            null
        }
    }

    private fun extractIdPrefix(raw: String): Int? {
        val window = raw.substring(0, minOf(raw.length, 256))
        val match = ID_PREFIX_REGEX.find(window) ?: return null
        val parsed = match.groupValues[1].toLongOrNull() ?: return null
        return if (parsed in 1L..Int.MAX_VALUE.toLong()) parsed.toInt() else null
    }

    private fun utf8ByteLength(text: String): Int {
        var count = 0
        var i = 0
        val len = text.length
        while (i < len) {
            val ch = text[i]
            if (ch.code < 0x80) {
                count += 1
            } else if (ch.code < 0x800) {
                count += 2
            } else if (Character.isHighSurrogate(ch) && i + 1 < len && Character.isLowSurrogate(text[i + 1])) {
                count += 4
                i++
            } else {
                count += 3
            }
            i++
        }
        return count
    }

    private fun hasCertificateMismatch(error: Throwable): Boolean {
        var current: Throwable? = error
        while (current != null) {
            if (current is PinnedCertificateMismatchException) return true
            current = current.cause
        }
        return false
    }

    companion object {
        const val NAME = "__ompAndroidPinnedSockets"
        private val FRAME_KEY = Regex("[0-9a-f]{64}")
        private val ID_PREFIX_REGEX = Regex(""""id"\s*:\s*(\d+)""")
        // Allow JSON-escaped send envelopes for valid 64 MiB UTF-8 payloads (up to 6x for \uXXXX escapes + envelope).
        private const val MAX_JSON_ENVELOPE_CHARS = 128 * 1024 * 1024 + 4096
        private const val MAX_MESSAGE_BYTES = 64L * 1024 * 1024
        private const val MAX_OUTBOUND_QUEUE_BYTES = 64L * 1024 * 1024
        private const val MAX_BACKLOG_BYTES = 64L * 1024 * 1024
        private const val MAX_BACKLOG_MESSAGES = 256
    }
}
