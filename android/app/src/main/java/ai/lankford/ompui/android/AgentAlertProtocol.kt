package ai.lankford.ompui.android

import com.squareup.moshi.JsonReader
import okhttp3.Response
import okio.Buffer
import java.io.IOException

/** No toString containing the token, and no item content or navigation targets in this protocol. */
internal class AlertPair(val token: String, val seq: Long)
internal class AlertPage(val seq: Long, val ids: Set<String>)

internal object AgentAlertProtocol {
    val pairingCode = Regex("[A-Za-z0-9_-]{32}")
    private val alertToken = Regex("ompa_alert_[A-Za-z0-9_-]{43}")

    fun pair(client: PinnedHostTransport, code: String): AlertPair {
        require(pairingCode.matches(code))
        client.alerts("""{"pairingCode":"$code"}""", null).use { response ->
            val reader = response.reader()
            var token: String? = null
            var seq: Long? = null
            reader.fields { name ->
                when (name) {
                    "token" -> token = reader.string().also { require(alertToken.matches(it)) }
                    "seq" -> seq = reader.sequence()
                    else -> throw IOException()
                }
            }
            require(reader.peek() == JsonReader.Token.END_DOCUMENT)
            return AlertPair(requireNotNull(token), requireNotNull(seq))
        }
    }

    /** Null is terminal revocation. Network errors, redirects and malformed results never move the cursor. */
    fun poll(client: PinnedHostTransport, token: String, after: Long): AlertPage? {
        require(alertToken.matches(token) && after >= 0)
        client.alerts("""{"after":$after}""", token).use { response ->
            when (response.code) {
                401, 403, 404, 410 -> return null
            }
            val reader = response.reader()
            val ids = linkedSetOf<String>()
            var seq: Long? = null
            var lastItem: Long? = null
            reader.fields { name ->
                when (name) {
                    "seq" -> seq = reader.sequence()
                    "items" -> {
                        reader.beginArray()
                        var highest = 0L
                        while (reader.hasNext()) {
                            var id: String? = null
                            var category: String? = null
                            var itemSeq: Long? = null
                            reader.fields { field ->
                                when (field) {
                                    "id" -> id = reader.string()
                                    "category" -> category = reader.string()
                                    "seq" -> itemSeq = reader.sequence()
                                    else -> throw IOException()
                                }
                            }
                            val key = requireNotNull(id)
                            require(key.isNotBlank() && key.length <= 512 && key.none { it.isISOControl() })
                            require(category == "decision" || category == "urgent" || category == "outcome")
                            val position = requireNotNull(itemSeq)
                            highest = maxOf(highest, position)
                            if (position > after) ids.add(key)
                        }
                        reader.endArray()
                        lastItem = highest
                    }
                    else -> throw IOException()
                }
            }
            require(reader.peek() == JsonReader.Token.END_DOCUMENT)
            val cursor = requireNotNull(seq)
            require(requireNotNull(lastItem) <= cursor)
            // A restored owner can have a lower high-water mark. Rebase without replaying old IDs.
            return AlertPage(cursor, ids)
        }
    }

    fun revoke(client: PinnedHostTransport, token: String) {
        require(alertToken.matches(token))
        client.alerts(null, token).use { if (it.code != 204) throw IOException() }
    }

    private fun Response.reader(): JsonReader {
        if (!isSuccessful || body?.contentType()?.let { it.type == "application" && it.subtype == "json" } != true) {
            throw IOException()
        }
        val text = PinnedHostTransport.readBoundedUtf8Body(this, 64 * 1024) ?: throw IOException()
        return JsonReader.of(Buffer().writeUtf8(text))
    }

    private inline fun JsonReader.fields(read: (String) -> Unit) {
        beginObject()
        val seen = mutableSetOf<String>()
        while (hasNext()) {
            val name = nextName()
            require(seen.add(name))
            read(name)
        }
        endObject()
    }

    private fun JsonReader.string(): String {
        require(peek() == JsonReader.Token.STRING)
        return nextString()
    }

    private fun JsonReader.sequence(): Long {
        require(peek() == JsonReader.Token.NUMBER)
        return nextString().toLong().also { require(it in 0..9_007_199_254_740_991L) }
    }
}
