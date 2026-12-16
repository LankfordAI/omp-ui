package ai.lankford.ompui.android

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.work.WorkManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** UI and worker share one process. Serialize local changes, never hold the lock over the network. */
internal class AgentAlerts(context: Context) {
    private val app = context.applicationContext
    private val saved = SavedHosts(app)
    private val store = AgentAlertStore(app)
    private val manager = checkNotNull(app.getSystemService(NotificationManager::class.java))

    fun enabled(host: AlertHost) = store.sealed(host) != null

    fun canPost(): Boolean {
        if (Build.VERSION.SDK_INT >= 33 && app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED) return false
        return manager.areNotificationsEnabled() && manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    private fun clearing() = app.getSharedPreferences("connection", Context.MODE_PRIVATE)
        .getBoolean(LocalDataClearer.PENDING, false) || LocalDataClearer.state.value == LocalDataClearer.State.CLEARING

    private fun stillSaved(host: AlertHost) = !clearing() && saved.get(host.origin)?.tlsFingerprint == host.pin

    fun restore() = synchronized(lock) {
        for (row in saved.all()) {
            val host = AlertHost.from(row) ?: continue
            if (enabled(host)) AgentAlertWorker.schedule(app, host)
        }
    }

    /** Called on user confirmation, before handing off to IO. A later sign-out invalidates the reservation. */
    fun pair(host: AlertHost, code: String, done: (Boolean) -> Unit) {
        val attempt = Any()
        synchronized(lock) {
            if (!stillSaved(host) || !canPost() || enabled(host) || host.key in pairing) {
                done(false)
                return
            }
            pairing[host.key] = attempt
        }
        scope.launch {
            var issued: AlertPair? = null
            val success = try {
                val result = PinnedHostTransport(host.origin, host.pin).use { AgentAlertProtocol.pair(it, code) }
                issued = result
                synchronized(lock) {
                    if (pairing[host.key] !== attempt || !stillSaved(host) || !canPost()) false
                    else {
                        manager.createNotificationChannel(NotificationChannel(CHANNEL, app.getString(R.string.agent_alert_title),
                            NotificationManager.IMPORTANCE_DEFAULT))
                        check(store.save(host, result))
                        AgentAlertWorker.schedule(app, host)
                        true
                    }
                }
            } catch (_: Exception) {
                false
            }
            synchronized(lock) {
                if (pairing.remove(host.key, attempt) && !success) store.remove(host.key)
            }
            if (!success) issued?.let { revoke(host, it.token) }
            done(success)
        }
    }

    fun disable(host: AlertHost) {
        val sealed = synchronized(lock) {
            pairing.remove(host.key)
            val value = store.sealed(host) ?: return
            cancel(host.key)
            value
        }
        // Local disable is immediate, including offline. No credential is copied into a deferred job.
        scope.launch { runCatching { store.decrypt(host, sealed) }.getOrNull()?.let { revoke(host, it) } }
    }

    private fun revoke(host: AlertHost, token: String) {
        runCatching { PinnedHostTransport(host.origin, host.pin).use { AgentAlertProtocol.revoke(it, token) } }
    }

    private fun cancel(key: String) {
        store.remove(key)
        WorkManager.getInstance(app).cancelUniqueWork(AgentAlertWorker.name(key))
        cancelNotifications("$CHANNEL:$key:")
    }

    fun clear(): Boolean = synchronized(lock) {
        pairing.clear()
        WorkManager.getInstance(app).cancelAllWorkByTag(AgentAlertWorker.TAG)
        cancelNotifications("$CHANNEL:")
        for (row in saved.all()) {
            val host = AlertHost.from(row) ?: continue
            val sealed = store.sealed(host) ?: continue
            val token = runCatching { store.decrypt(host, sealed) }.getOrNull() ?: continue
            scope.launch { revoke(host, token) }
        }
        runCatching { store.clear() }.getOrDefault(false)
    }

    private fun cancelNotifications(prefix: String) {
        for (item in manager.activeNotifications) {
            if (item.tag?.startsWith(prefix) == true) manager.cancel(item.tag, item.id)
        }
    }

    class Check(val host: AlertHost, val sealed: String, val token: String, val after: Long)

    fun beginCheck(key: String): Check? = synchronized(lock) {
        if (clearing()) return@synchronized null
        val host = saved.all().firstNotNullOfOrNull { AlertHost.from(it)?.takeIf { h -> h.key == key } }
        val sealed = host?.let { store.sealed(it) }
        if (host == null || sealed == null || store.cursor(host) < 0) {
            cancel(key)
            return@synchronized null
        }
        if (!canPost()) return@synchronized null
        val token = runCatching { store.decrypt(host, sealed) }.getOrNull()
        if (token == null) {
            cancel(key)
            return@synchronized null
        }
        Check(host, sealed, token, store.cursor(host))
    }

    fun finishCheck(request: Check, page: AlertPage?) = synchronized(lock) {
        val host = request.host
        if (!stillSaved(host) || store.sealed(host) != request.sealed || store.cursor(host) != request.after) return@synchronized
        if (page == null) {
            cancel(host.key)
            return@synchronized
        }
        if (!canPost()) return@synchronized
        if (page.ids.isNotEmpty()) {
            val notification = Notification.Builder(app, CHANNEL)
                .setSmallIcon(R.drawable.ic_agent_alert)
                .setContentTitle(app.getString(R.string.agent_alert_notification))
                .setContentText(app.getString(R.string.agent_alert_open))
                .setContentIntent(queueIntent(request.sealed))
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                .build()
            for (id in page.ids) manager.notify("$CHANNEL:${host.key}:${alertDigest(id)}", 1, notification)
        }
        if (page.seq != request.after) check(store.advance(host, page.seq))
    }

    /** Identifier is unique to this opt-in, not a host URL, bearer, item ID or authority to sign in. */
    private fun queueIntent(sealed: String): PendingIntent {
        val intent = Intent(app, MainActivity::class.java)
            .setAction(OPEN_QUEUE)
            .setIdentifier(alertDigest(sealed))
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(app, 0, intent, PendingIntent.FLAG_IMMUTABLE)
    }

    fun queueHost(intent: Intent): AlertHost? = synchronized(lock) {
        if (intent.action != OPEN_QUEUE || intent.data != null || clearing()) return@synchronized null
        val identifier = intent.identifier ?: return@synchronized null
        saved.all().firstNotNullOfOrNull { row ->
            val host = AlertHost.from(row) ?: return@firstNotNullOfOrNull null
            host.takeIf { store.sealed(host)?.let(::alertDigest) == identifier }
        }
    }

    companion object {
        private const val CHANNEL = "agent-alerts"
        private const val OPEN_QUEUE = "ai.lankford.ompui.android.OPEN_AGENT_QUEUE"
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        private val lock = Any()
        private val pairing = mutableMapOf<String, Any>()
    }
}
