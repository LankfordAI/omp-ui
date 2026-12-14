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
        val socket: WebSocket,
        var open: Boolean = false,
    )

    private val main = Handler(Looper.getMainLooper())
    private var replyProxy: JavaScriptReplyProxy? = null
    private var reliable: LaneSocket? = null
    private var frames: LaneSocket? = null
    private var maximumId = 0
    private var closed = false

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
            message.type != WebMessageCompat.TYPE_STRING ||
            !HostPolicy.isTrusted(sourceOrigin.toString(), viewOrigin) ||
            !HostPolicy.isTrusted(view.url, viewOrigin)) return
        val value = message.data ?: return
        if (value.length > MAX_CONTROL_CHARS) return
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
        val client = transport() ?: run { postError(id, lane, proxy); return }
        val secret = credential() ?: run {
            postError(id, lane, proxy)
            onUnauthorized()
            return
        }
        val previous = if (lane == SocketLane.RELIABLE) reliable else frames
        if (lane == SocketLane.RELIABLE) {
            reliable = null
            frames?.socket?.close(1000, null)
            frames = null
        } else frames = null
        previous?.socket?.close(1000, null)
        try {
            val socket = client.openSocket(lane, key, secret, SocketEvents(id, lane, proxy))
            val record = LaneSocket(id, lane, proxy, socket)
            if (closed || replyProxy !== proxy || !ownsView()) socket.close(1000, null)
            else if (lane == SocketLane.RELIABLE) reliable = record else frames = record
        } catch (error: Throwable) {
            postError(id, lane, proxy)
        }
    }

    private fun send(request: JSONObject, id: Int, proxy: JavaScriptReplyProxy) {
        if (request.keys().asSequence().toSet() != setOf("op", "id", "text") ||
            request.optString("op") != "send") return
        val record = find(id) ?: return
        if (record.proxy !== proxy) return
        val text = request.opt("text") as? String ?: return
        val size = text.toByteArray(Charsets.UTF_8).size
        if (size > MAX_MESSAGE_BYTES || record.socket.queueSize() + size > MAX_MESSAGE_BYTES) {
            record.socket.close(1009, "Native send queue limit exceeded")
            return
        }
        if (!record.socket.send(text)) postError(id, record.lane, proxy)
    }

    private fun close(id: Int, proxy: JavaScriptReplyProxy) {
        val record = find(id) ?: return
        if (record.proxy !== proxy) return
        record.socket.close(1000, null)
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

    private fun postOpen(id: Int, lane: SocketLane, proxy: JavaScriptReplyProxy) {
        val record = find(id) ?: return
        if (record.lane == lane && record.proxy === proxy) post(proxy, JSONObject().put("event", "open").put("id", id).toString())
    }

    private fun postError(id: Int, lane: SocketLane, proxy: JavaScriptReplyProxy) {
        val record = find(id)
        if (record == null || (record.lane == lane && record.proxy === proxy)) {
            post(proxy, JSONObject().put("event", "error").put("id", id).toString())
        }
    }

    private fun postText(id: Int, lane: SocketLane, proxy: JavaScriptReplyProxy, text: String) {
        val record = find(id) ?: return
        if (record.lane != lane || record.proxy !== proxy || text.toByteArray(Charsets.UTF_8).size > MAX_MESSAGE_BYTES) return
        post(proxy, JSONObject().put("event", "text").put("id", id).put("text", text).toString())
    }

    private fun postClose(id: Int, lane: SocketLane, proxy: JavaScriptReplyProxy, code: Int) {
        remove(id, lane) ?: return
        if (lane == SocketLane.RELIABLE) {
            val dependent = frames
            frames = null
            dependent?.socket?.close(1000, null)
            if (dependent != null && dependent.proxy === replyProxy) {
                post(dependent.proxy, JSONObject().put("event", "close").put("id", dependent.id).put("code", 1006).toString())
            }
        }
        if (proxy === replyProxy) post(proxy, JSONObject().put("event", "close").put("id", id).put("code", code).toString())
    }

    private fun postBinary(id: Int, lane: SocketLane, proxy: JavaScriptReplyProxy, bytes: ByteString) {
        val record = find(id) ?: return
        if (record.lane != lane || record.proxy !== proxy || bytes.size > MAX_MESSAGE_BYTES) return
        val payload = bytes.toByteArray()
        val message = ByteArray(payload.size + 4)
        message[0] = (id ushr 24).toByte()
        message[1] = (id ushr 16).toByte()
        message[2] = (id ushr 8).toByte()
        message[3] = id.toByte()
        payload.copyInto(message, 4)
        post(proxy, message)
    }

    private fun post(proxy: JavaScriptReplyProxy, value: String) {
        if (!closed && proxy === replyProxy && ownsView()) runCatching { proxy.postMessage(value) }
    }

    private fun post(proxy: JavaScriptReplyProxy, value: ByteArray) {
        if (!closed && proxy === replyProxy && ownsView()) runCatching { proxy.postMessage(value) }
    }

    /** Invalidates the old document before any request from its replacement is admitted. */
    fun resetDocument() {
        if (closed) return
        replyProxy = null
        maximumId = 0
        reliable?.socket?.close(1000, null)
        frames?.socket?.close(1000, null)
        reliable = null
        frames = null
    }

    fun close(removeListener: Boolean = true) {
        if (closed) return
        closed = true
        resetDocumentSockets()
        if (removeListener) WebViewCompat.removeWebMessageListener(webView, NAME)
    }

    private fun resetDocumentSockets() {
        reliable?.socket?.close(1000, null)
        frames?.socket?.close(1000, null)
        reliable = null
        frames = null
        replyProxy = null
    }

    private inner class SocketEvents(
        private val id: Int,
        private val lane: SocketLane,
        private val proxy: JavaScriptReplyProxy,
    ) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            main.post {
                val record = find(id) ?: return@post
                if (record.socket !== webSocket) return@post
                record.open = true
                postOpen(id, lane, proxy)
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            main.post { if (find(id)?.socket === webSocket) postText(id, lane, proxy, text) }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            main.post { if (find(id)?.socket === webSocket) postBinary(id, lane, proxy, bytes) }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(code, reason)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            main.post { if (find(id)?.socket === webSocket) postClose(id, lane, proxy, code) }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            main.post {
                if (find(id)?.socket !== webSocket) return@post
                postError(id, lane, proxy)
                postClose(id, lane, proxy, 1006)
                if (lane == SocketLane.RELIABLE && response?.code == 401) onUnauthorized()
                if (hasCertificateMismatch(t)) onTransportFailure(t)
            }
        }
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
        private const val MAX_CONTROL_CHARS = 64 * 1024 * 1024
        private const val MAX_MESSAGE_BYTES = 64L * 1024 * 1024
    }
}
