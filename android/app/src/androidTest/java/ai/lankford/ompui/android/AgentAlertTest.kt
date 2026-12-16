package ai.lankford.ompui.android

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import android.widget.ListView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import androidx.work.ListenableWorker
import androidx.work.WorkManager
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.workDataOf
import okhttp3.mockwebserver.MockResponse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestRule
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Only the disposable app sandbox and synthetic loopback TLS origins; no host or emulator shell commands. */
@RunWith(AndroidJUnit4::class)
class AgentAlertTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val manager get() = checkNotNull(context.getSystemService(NotificationManager::class.java))
    private val code = "x".repeat(32)
    private val token = "ompa_alert_" + "y".repeat(43)
    private val endpoint = "/agents/v1/alerts"

    @get:Rule val permission: TestRule = if (Build.VERSION.SDK_INT >= 33) {
        GrantPermissionRule.grant(Manifest.permission.POST_NOTIFICATIONS)
    } else TestRule { base, _ -> base }

    private fun fixture(test: (TestPinnedTlsHost, AlertHost) -> Unit) {
        val preferences = context.getSharedPreferences("connection", Context.MODE_PRIVATE)
        val original = preferences.getString("origin", null)
        val hosts = SavedHosts(context)
        TestPinnedTlsHost(host = "127.0.0.1").use { server ->
            assertNull(hosts.get(server.origin))
            assertTrue(hosts.commitPin(server.origin, server.fingerprint))
            val host = checkNotNull(AlertHost.from(checkNotNull(hosts.get(server.origin))))
            val used = AtomicBoolean(false)
            server.alertHandler.set { request ->
                when {
                    request.headers.containsKey("cookie") -> MockResponse().setResponseCode(403)
                    request.body == """{"pairingCode":"$code"}""" && request.headers["authorization"] == null &&
                        used.compareAndSet(false, true) -> json("""{"token":"$token","seq":4}""")
                    request.headers["authorization"] != "Bearer $token" -> MockResponse().setResponseCode(401)
                    request.method == "DELETE" -> MockResponse().setResponseCode(204)
                    request.body == """{"after":4}""" -> json("""{"items":[
                        {"id":"private-id","seq":5,"category":"decision"},
                        {"id":"private-id","seq":6,"category":"urgent"}],"seq":6}""")
                    request.body == """{"after":6}""" -> json("""{"items":[],"seq":6}""")
                    else -> MockResponse().setResponseCode(400)
                }
            }
            try {
                test(server, host)
            } finally {
                AgentAlerts(context).disable(host)
                SavedSignIns(context).deletePinnedSession(host.origin, host.pin)
                hosts.remove(host.origin)
                preferences.edit().putString("origin", original).commit()
            }
        }
    }

    @Test fun nativeOptInClosedActivityCheckAndAuthenticatedQueueReconnect() = fixture { server, host ->
        val alerts = AgentAlerts(context)
        val store = AgentAlertStore(context)
        assertFalse(alerts.enabled(host))
        assertTrue(work(host).isEmpty())
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            menu(scenario, host, R.string.agent_alert_enable)
            submitAlertCode()
            await("Unique scheduled check") { work(host).size == 1 }
            assertEquals(4L, store.cursor(host))
            assertNull(SavedSignIns(context).readPinnedSession(host.origin, host.pin))
        }
        val prefs = context.getSharedPreferences(AgentAlertStore.FILE, Context.MODE_PRIVATE)
        val persisted = prefs.all.toString()
        for (secret in listOf(code, token, "private-id", server.activeCookie.get())) assertFalse(persisted.contains(secret))
        assertEquals(ListenableWorker.Result.success(), runCheck(host))
        await("One generic notification") { notifications(host).size == 1 }
        val notice = notifications(host).single().notification
        assertEquals(context.getString(R.string.agent_alert_notification), notice.extras.getString(Notification.EXTRA_TITLE))
        assertEquals(context.getString(R.string.agent_alert_open), notice.extras.getString(Notification.EXTRA_TEXT))
        assertFalse(notice.extras.toString().contains("private-id"))
        if (Build.VERSION.SDK_INT >= 31) assertTrue(notice.contentIntent.isImmutable)
        assertEquals(6L, store.cursor(host))
        assertFalse(prefs.all.toString().contains("private-id"))
        assertEquals(ListenableWorker.Result.success(), runCheck(host))
        assertEquals(1, notifications(host).size)
        assertTrue(server.calls.all { it.path == endpoint && it.headers["cookie"] == null })
        assertEquals("""{"after":6}""", server.calls.last().body)

        // General authentication is provided only for the normal foreground host path, never the worker.
        val session = PinnedSession(server.activeCookie.get(), System.currentTimeMillis() + 600_000)
        assertTrue(SavedSignIns(context).writePinnedSession(host.origin, host.pin, session))
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            assertEquals(1, work(host).size)
            repeat(2) { iteration ->
                var previous: WebView? = null
                scenario.onActivity { previous = it.findViewById(R.id.remote_webview) }
                notice.contentIntent.send()
                await("Fresh authenticated document") {
                    server.calls.count { it.path == "/" && it.headers["cookie"] == "omp_ui_token=${session.cookieValue}" } > iteration &&
                        queueLoaded(scenario, host, previous)
                }
            }
            assertFalse(server.calls.any { it.path.contains("agents=queue") || it.path != endpoint && it.headers.containsKey("authorization") })
            scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
            await("Host menu visible") { onMain { roots().any { it.findViewById<View>(R.id.saved_hosts_list)?.isShown == true } } }
            menu(scenario, host, R.string.host_menu_forget_sign_in)
            await("Sign-out cancels and revokes") {
                !alerts.enabled(host) && notifications(host).isEmpty() && work(host).isEmpty() &&
                    server.calls.any { it.method == "DELETE" && it.path == endpoint && it.headers["authorization"] == "Bearer $token" }
            }
            assertNull(SavedSignIns(context).readPinnedSession(host.origin, host.pin))
        }
    }

    // Hold the permission result across a real Activity save/restore without revoking the runner's permission.
    @Test fun recreatedPermissionGrantResumesOnceAndStillRequiresExplicitPairing() = fixture { server, host ->
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { assertTrue(it.beginAlertPermission(host)) }
            SavedHosts(context).rename(host.origin, "Renamed")
            scenario.recreate()
            assertNoAlertDialog()
            scenario.onActivity { activity ->
                activity.onAlertPermissionResult(granted = true)
                activity.onAlertPermissionResult(granted = true)
            }
            assertTrue(server.calls.isEmpty())
            assertTrue(work(host).isEmpty())
            submitAlertCode()
            assertNoAlertDialog()
            await("Paired with original host") { work(host).size == 1 }
            assertEquals(4L, AgentAlertStore(context).cursor(host))
            assertEquals(1, server.calls.count { it.body == """{"pairingCode":"$code"}""" })
        }
    }

    @Test fun recreatedPermissionDenialExplainsSettingsAndConsumesTheRequest() = fixture { server, host ->
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { assertTrue(it.beginAlertPermission(host)) }
            scenario.recreate()
            scenario.onActivity { it.onAlertPermissionResult(granted = false) }
            await("Blocked notifications explanation") {
                onMain {
                    val dialog = roots().firstOrNull {
                        it.findViewById<android.widget.TextView>(android.R.id.message)?.text?.toString() ==
                            context.getString(R.string.agent_alert_denied)
                    } ?: return@onMain false
                    dialog.findViewById<Button>(android.R.id.button1).performClick()
                }
            }
            scenario.onActivity { it.onAlertPermissionResult(granted = true) }
            assertNoAlertDialog()
            assertTrue(server.calls.isEmpty())
            assertTrue(work(host).isEmpty())
        }
    }

    @Test fun replacementDuringRecreationInvalidatesEvenALaterReturnToTheOldPin() = fixture { server, host ->
        val saved = SavedHosts(context)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { assertTrue(it.beginAlertPermission(host)) }
            assertTrue(saved.commitPin(host.origin, "sha256:" + alertDigest("replacement")))
            scenario.recreate()
            scenario.onActivity { assertFalse(it.beginAlertPermission(host)) }
            assertTrue(saved.commitPin(host.origin, host.pin))
            scenario.onActivity { it.onAlertPermissionResult(granted = true) }
            assertNoAlertDialog()
            assertTrue(server.calls.isEmpty())
            assertTrue(work(host).isEmpty())
        }
    }

    @Test fun pinChangedOrRemovedAfterRestoreDropsGrantAndDenial() = fixture { server, host ->
        val saved = SavedHosts(context)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            for (grant in listOf(true, false)) {
                scenario.onActivity { assertTrue(it.beginAlertPermission(host)) }
                scenario.recreate()
                if (grant) assertTrue(saved.commitPin(host.origin, "sha256:" + alertDigest("replacement")))
                else saved.remove(host.origin)
                scenario.onActivity { it.onAlertPermissionResult(granted = grant) }
                assertNoAlertDialog()
                assertTrue(saved.commitPin(host.origin, host.pin))
                scenario.onActivity { it.onAlertPermissionResult(granted = true) }
                assertNoAlertDialog()
            }
            assertTrue(server.calls.isEmpty())
            assertTrue(work(host).isEmpty())
        }
    }

    @Test fun forgettingSignInCancelsRestoredPermissionEvenWhenPinIsUnchanged() = fixture { server, host ->
        val session = PinnedSession(server.activeCookie.get(), System.currentTimeMillis() + 600_000)
        val signIns = SavedSignIns(context)
        assertTrue(signIns.writePinnedSession(host.origin, host.pin, session))
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            scenario.onActivity { assertTrue(it.beginAlertPermission(host)) }
            scenario.recreate()
            menu(scenario, host, R.string.host_menu_forget_sign_in)
            assertNull(signIns.readPinnedSession(host.origin, host.pin))
            assertEquals(host.pin, SavedHosts(context).get(host.origin)?.tlsFingerprint)
            scenario.onActivity { it.onAlertPermissionResult(granted = true) }
            assertNoAlertDialog()
            assertTrue(server.calls.isEmpty())
            assertTrue(work(host).isEmpty())
        }
    }

    @Test fun deniedPermissionDoesNotExchangeTheCodeOrReadTheFeed() = fixture { server, host ->
        assumeTrue(Build.VERSION.SDK_INT >= 33)
        val denied = AgentAlerts(object : ContextWrapper(context) {
            override fun getApplicationContext(): Context = this
            override fun checkSelfPermission(permission: String) = PackageManager.PERMISSION_DENIED
        })
        assertFalse(denied.canPost())
        assertFalse(pair(denied, host))
        assertFalse(denied.enabled(host))
        assertTrue(work(host).isEmpty())
        assertTrue(pair(AgentAlerts(context), host))
        assertNull(denied.beginCheck(host.key))
        assertEquals(1, server.calls.size)
        assertEquals(4L, AgentAlertStore(context).cursor(host))
        assertTrue(notifications(host).isEmpty())
        denied.disable(host)
        await("Disable still works without notification permission") { server.calls.any { it.method == "DELETE" } }
    }

    @Test fun transientFailureKeepsCursorButRevocationRemovesWorkAndNotifications() = fixture { server, host ->
        val alerts = AgentAlerts(context)
        assertTrue(pair(alerts, host))
        val original = server.alertHandler.get()
        server.alertHandler.set { MockResponse().setResponseCode(503) }
        assertEquals(ListenableWorker.Result.retry(), runCheck(host))
        assertEquals(4L, AgentAlertStore(context).cursor(host))
        assertTrue(notifications(host).isEmpty())
        server.alertHandler.set(original)
        assertEquals(ListenableWorker.Result.success(), runCheck(host))
        await("Notification before revoke") { notifications(host).size == 1 }
        server.alertHandler.set { MockResponse().setResponseCode(401) }
        assertEquals(ListenableWorker.Result.success(), runCheck(host))
        await("Revoke cleared work and notices") { work(host).isEmpty() && notifications(host).isEmpty() }
        assertFalse(alerts.enabled(host))
        assertEquals(-1L, AgentAlertStore(context).cursor(host))
    }

    @Test fun disabledSubscriptionCannotBeRevivedByLateDeliveryOrAnOldIntent() = fixture { server, host ->
        val alerts = AgentAlerts(context)
        assertTrue(pair(alerts, host))
        val pending = checkNotNull(alerts.beginCheck(host.key))
        val intent = Intent(context, MainActivity::class.java).setAction("ai.lankford.ompui.android.OPEN_AGENT_QUEUE")
            .setIdentifier(alertDigest(pending.sealed))
        assertNotNull(alerts.queueHost(intent))
        assertNull(alerts.queueHost(Intent(intent).setIdentifier(host.key)))
        alerts.disable(host)
        alerts.finishCheck(pending, AlertPage(7, setOf("private-id")))
        await("Revoked with DELETE") { server.calls.any { it.method == "DELETE" } && work(host).isEmpty() }
        assertNull(alerts.queueHost(intent))
        assertFalse(alerts.enabled(host))
        assertTrue(notifications(host).isEmpty())
    }

    @Test fun replacementTlsKeyGetsNoCredentialAndStopsChecks() = fixture { server, host ->
        val alerts = AgentAlerts(context)
        assertTrue(pair(alerts, host))
        server.rotateKeyOnSameOrigin().use { changed ->
            assertEquals(ListenableWorker.Result.success(), runCheck(host))
            await("Key replacement cancelled work") { work(host).isEmpty() }
            assertTrue(changed.calls.isEmpty())
            assertFalse(alerts.enabled(host))
            assertTrue(notifications(host).isEmpty())
        }
    }

    private fun submitAlertCode() {
        await("Native code prompt") {
            onMain {
                val root = roots().firstOrNull { it.findViewById<View>(R.id.agent_alert_code)?.isShown == true }
                    ?: return@onMain false
                root.findViewById<EditText>(R.id.agent_alert_code).setText(code)
                root.findViewById<Button>(android.R.id.button1).performClick()
            }
        }
    }

    private fun assertNoAlertDialog() {
        instrumentation.waitForIdleSync()
        assertFalse(onMain {
            roots().any { it.findViewById<View>(R.id.agent_alert_code)?.isShown == true ||
                it.findViewById<View>(android.R.id.message)?.isShown == true }
        })
    }

    private fun pair(alerts: AgentAlerts, host: AlertHost): Boolean {
        val done = CountDownLatch(1)
        var paired = false
        alerts.pair(host, code) { paired = it; done.countDown() }
        assertTrue(done.await(10, TimeUnit.SECONDS))
        return paired
    }

    private fun runCheck(host: AlertHost) = TestListenableWorkerBuilder<AgentAlertWorker>(context,
        inputData = workDataOf(AgentAlertWorker.HOST to host.key)).build().doWork()

    private fun work(host: AlertHost) = WorkManager.getInstance(context)
        .getWorkInfosForUniqueWork(AgentAlertWorker.name(host.key)).get(5, TimeUnit.SECONDS).filterNot { it.state.isFinished }

    private fun notifications(host: AlertHost) = manager.activeNotifications.filter { it.tag?.startsWith("agent-alerts:${host.key}:") == true }

    private fun queueLoaded(scenario: ActivityScenario<MainActivity>, host: AlertHost, previous: WebView?): Boolean {
        val expected = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.pin) + "/?agents=queue"
        val done = CountDownLatch(1)
        var loaded = false
        scenario.onActivity { activity ->
            val view = activity.findViewById<WebView>(R.id.remote_webview)
            if (view === previous || view?.url != expected) done.countDown()
            else view.evaluateJavascript("window.ready === true && location.search === '?agents=queue' && !!document.querySelector('#signed-in')") {
                loaded = it == "true"
                done.countDown()
            }
        }
        return done.await(1, TimeUnit.SECONDS) && loaded
    }

    private fun menu(scenario: ActivityScenario<MainActivity>, host: AlertHost, action: Int) {
        scenario.onActivity { activity ->
            val row = checkNotNull(activity.findViewById<ViewGroup>(R.id.saved_hosts_list).findViewWithTag<ViewGroup>(host.origin))
            assertTrue((row.getChildAt(1) as Button).performClick())
        }
        await("Host menu action") {
            onMain {
                val list = roots().firstNotNullOfOrNull { findList(it) } ?: return@onMain false
                val index = (0 until list.count).firstOrNull { list.getItemAtPosition(it) == context.getString(action) }
                    ?: return@onMain false
                list.performItemClick(list.getChildAt(index - list.firstVisiblePosition), index, list.getItemIdAtPosition(index))
            }
        }
    }

    private fun findList(view: View): ListView? {
        if (view is ListView && view.isShown && view.childCount > 0) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) findList(view.getChildAt(i))?.let { return it }
        return null
    }

    private fun roots() = WindowInspector.getGlobalWindowViews().filter { it.isShown }

    private fun onMain(block: () -> Boolean): Boolean {
        var result = false
        instrumentation.runOnMainSync { result = block() }
        return result
    }

    private fun await(label: String, condition: () -> Boolean) {
        val until = SystemClock.uptimeMillis() + 15_000
        while (!condition()) {
            check(SystemClock.uptimeMillis() < until) { label }
            SystemClock.sleep(50)
        }
    }

    private fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
}
