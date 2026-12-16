package ai.lankford.ompui.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal fun alertDigest(value: String): String = Base64.getUrlEncoder().withoutPadding()
    .encodeToString(MessageDigest.getInstance("SHA-256").digest(value.toByteArray()))

internal class AlertHost private constructor(val origin: String, val pin: String) {
    val key = alertDigest("$origin\n$pin")

    fun matches(saved: SavedHost?): Boolean = saved != null && saved.origin == origin && saved.tlsFingerprint == pin

    companion object {
        fun find(key: String, saved: List<SavedHost>): AlertHost? =
            saved.firstNotNullOfOrNull { row -> from(row)?.takeIf { it.key == key } }

        fun from(host: SavedHost): AlertHost? {
            val pin = host.tlsFingerprint ?: return null
            if (!HostPolicy.isValidCanonicalFingerprint(pin) || !host.origin.startsWith("https://")) return null
            return AlertHost(host.origin, pin)
        }
    }
}

/** Scoped separately from all sign-ins. No code, notification IDs, item content or general credentials. */
internal class AgentAlertStore(context: Context) {
    private val preferences = context.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun sealed(host: AlertHost): String? = preferences.getString(host.key, null)
    fun cursor(host: AlertHost): Long = preferences.getLong("seq:${host.key}", -1)

    fun save(host: AlertHost, pair: AlertPair): Boolean {
        val key = keyStore().getKey(ALIAS, null) as? SecretKey ?: KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, KEYSTORE,
        ).apply {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
        }.generateKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(host.key.toByteArray())
        val encrypted = cipher.doFinal(pair.token.toByteArray())
        val sealed = Base64.getEncoder().encodeToString(cipher.iv + encrypted)
        return preferences.edit().putString(host.key, sealed).putLong("seq:${host.key}", pair.seq).commit()
    }

    fun decrypt(host: AlertHost, sealed: String): String {
        val bytes = Base64.getDecoder().decode(sealed)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, keyStore().getKey(ALIAS, null), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(host.key.toByteArray())
        return String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.UTF_8)
    }

    fun advance(host: AlertHost, seq: Long): Boolean = preferences.edit().putLong("seq:${host.key}", seq).commit()

    fun remove(key: String) {
        preferences.edit().remove(key).remove("seq:$key").commit()
    }

    fun clear(): Boolean {
        val cleared = preferences.edit().clear().commit()
        keyStore().deleteEntry(ALIAS)
        return cleared
    }

    companion object {
        const val FILE = "agent_alerts"
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ALIAS = "omp-ui-agent-alerts"
        private fun keyStore() = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    }
}
