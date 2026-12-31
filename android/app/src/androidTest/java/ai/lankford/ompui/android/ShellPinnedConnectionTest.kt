package ai.lankford.ompui.android

import android.content.Context
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.inspector.WindowInspector
import android.webkit.CookieManager
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.net.URLEncoder
import java.security.KeyStore
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * End-to-end Android WebView instrumentation tests for certificate-pinned desktop pairing.
 *
 * Uses a real local TLS server ([TestPinnedTlsHost]) with self-signed ECDSA certificates and
 * exercises the real WebView, `MainActivity`, `PinnedHostTransport`, `PinnedSocketBridge`,
 * `SavedHosts`, and `SavedSignIns` integration.
 */
@RunWith(AndroidJUnit4::class)
class ShellPinnedConnectionTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val connection get() = context.getSharedPreferences("connection", Context.MODE_PRIVATE)
    private val signInPreferences get() = context.getSharedPreferences(SavedSignIns.FILE, Context.MODE_PRIVATE)

    @Before fun resetBefore() { resetState() }
    @After fun resetAfter() { resetState() }

    @Test fun qrPayloadPairingVerifiesFingerprintStripsSecretAndRejectsInvalidQr() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)

                var invalidAccepted = true
                scenario.onActivity { activity ->
                    invalidAccepted = activity.onQrPayloadScanned("WIFI:T:WPA;S:Guest;P:topsecret;;")
                }
                assertFalse("Invalid QR payload should be rejected", invalidAccepted)
                scenario.onActivity { activity ->
                    val message = activity.findViewById<TextView>(R.id.connection_message).text.toString()
                    assertFalse("Error message must not echo raw QR secret", message.contains("topsecret"))
                }
                assertTrue("Invalid QR must not make network calls", host.calls.isEmpty())

                var validAccepted = false
                scenario.onActivity { activity ->
                    validAccepted = activity.onQrPayloadScanned(host.pairingLink)
                }
                assertTrue("Valid pairing QR should be accepted", validAccepted)
                scenario.onActivity { activity ->
                    val text = activity.findViewById<EditText>(R.id.host_address).text.toString()
                    assertEquals(host.origin, text)
                    assertFalse("Address field must strip ?fp= and ?t=", text.contains("?"))
                }

                confirmFingerprintDialog(host.origin, host.fingerprint)
                submitPasswordDialog(TestPinnedTlsHost.DEFAULT_PASSWORD)
                waitForPinnedPage(scenario, expectedViewOrigin)
                dismissSaveHostDialogIfShowing()

                assertVirtualOriginAndPersistence(scenario, host.origin, host.fingerprint, expectedViewOrigin)
            }
        }
    }

    @Test fun passwordPairingEstablishesVirtualOriginBothLanesAndNativeAssets() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)

                openAddress(scenario, host.pairingLink)
                confirmFingerprintDialog(host.origin, host.fingerprint)
                submitPasswordDialog(TestPinnedTlsHost.DEFAULT_PASSWORD)
                waitForPinnedPage(scenario, expectedViewOrigin)
                dismissSaveHostDialogIfShowing()

                assertVirtualOriginAndPersistence(scenario, host.origin, host.fingerprint, expectedViewOrigin)
                assertEquals("true", js(scenario, "window.pinnedAssetLoaded === true"))
                assertTrue("Asset JS was not fetched natively", host.calls.any { it.path == "/assets/app.js" && it.method == "GET" })
                assertTrue("Native POST /login did not occur", host.calls.any { it.path == "/login" && it.method == "POST" })
                assertFalse("Raw password persisted in preferences", connection.all.toString().contains(TestPinnedTlsHost.DEFAULT_PASSWORD))
                assertFalse("Raw password persisted in sign_ins", signInPreferences.all.toString().contains(TestPinnedTlsHost.DEFAULT_PASSWORD))
                assertFalse("Derived cookie leaked into WebView CookieManager", CookieManager.getInstance().getCookie(host.origin).orEmpty().contains(TestPinnedTlsHost.DEFAULT_COOKIE))
                assertFalse("Derived cookie leaked into virtual origin CookieManager", CookieManager.getInstance().getCookie(expectedViewOrigin).orEmpty().contains(TestPinnedTlsHost.DEFAULT_COOKIE))

                val healthStatus = jsAsync(scenario, "fetch('/healthz').then(r => String(r.status))")
                assertEquals("\"200\"", healthStatus)
                assertTrue("Healthz probe was not proxied natively", host.calls.any { it.path == "/healthz" })

                val manifestStatus = jsAsync(scenario, "fetch('/manifest.webmanifest').then(r => String(r.status))")
                assertEquals("\"200\"", manifestStatus)
                val iconStatus = jsAsync(scenario, "fetch('/icon.png').then(r => String(r.status))")
                assertEquals("\"200\"", iconStatus)
                val downloadFetch = jsAsync(scenario, "fetch('/assets/download.txt').then(r => r.text())")
                assertEquals(JSONObject.quote(TestPinnedTlsHost.DEFAULT_DOWNLOAD_PAYLOAD), downloadFetch)
                val blobRead = jsAsync(scenario, """
                    (() => {
                      const url = URL.createObjectURL(new Blob(['same-origin-blob'], {type:'text/plain'}));
                      return fetch(url).then(r => r.text());
                    })()
                """.trimIndent())
                assertEquals("\"same-origin-blob\"", blobRead)

                // Exercise both socket lanes including binary frames via __ompAndroidPinnedSockets.
                assertEquals("true", js(scenario, "window.pinnedTest.bridgeAvailable === true"))
                val reliableId = js(scenario, "String(window.pinnedTest.open('reliable'))").trim('"').toInt()
                await("Reliable socket did not open") {
                    hasBridgeEvent(scenario, reliableId, "open")
                }
                await("Reliable socket did not deliver hello text") {
                    hasBridgeTextContaining(scenario, reliableId, "\"lane\":\"reliable\"")
                }

                js(scenario, "window.pinnedTest.send($reliableId, 'hello-reliable')")
                await("Reliable socket did not echo text") {
                    hasBridgeTextContaining(scenario, reliableId, "hello-reliable")
                }
                assertTrue(host.reliableMessages.contains("hello-reliable"))

                js(scenario, "window.pinnedTest.send($reliableId, 'ping-binary')")
                await("Reliable socket did not deliver binary payload") {
                    binaryBytesFor(scenario, reliableId) == TestPinnedTlsHost.RELIABLE_BINARY_PAYLOAD.map { it.toInt() and 0xff }
                }

                val frameKey = TestPinnedTlsHost.DEFAULT_FRAME_KEY
                val framesId = js(scenario, "String(window.pinnedTest.open('frames', ${JSONObject.quote(frameKey)}))").trim('"').toInt()
                await("Frames socket did not open") {
                    hasBridgeEvent(scenario, framesId, "open")
                }
                await("Frames socket did not deliver initial binary frame") {
                    binaryBytesFor(scenario, framesId) == TestPinnedTlsHost.FRAME_BINARY_PAYLOAD.map { it.toInt() and 0xff }
                }
                assertTrue("Frames upgrade did not carry key", host.frameKeys.contains(frameKey))

                js(scenario, "window.pinnedTest.send($framesId, 'frame-ack-1')")
                await("Frames socket did not receive text ack") {
                    host.frameMessages.contains("frame-ack-1") &&
                        hasBridgeTextContaining(scenario, framesId, "frame-ack-1")
                }
            }
        }
    }

    @Test fun escapedJsonEnvelopeDoesNotDropValidLargeSend() {
        TestPinnedTlsHost(host = "localhost", mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                pairWithPassword(scenario, host, TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint))
                val reliableId = js(scenario, "String(window.pinnedTest.open('reliable'))").trim('"').toInt()
                await("Reliable lane did not open for envelope boundary") { hasBridgeEvent(scenario, reliableId, "open") }
                val size = 33 * 1024 * 1024
                js(scenario, "window.pinnedTest.send($reliableId, '\"'.repeat($size))")
                await("Binary UTF-8 send above 32 MiB did not reach the server") {
                    host.reliableMessages.any { it.length == size && it.all { char -> char == '\"' } }
                }
                val jsonSize = 20 * 1024 * 1024
                js(scenario, "window.pinnedTest.sendJson($reliableId, '\\\\'.repeat($jsonSize))")
                await("Escaped JSON send did not reach the server") {
                    host.reliableMessages.any { it.length == jsonSize && it.all { char -> char == '\\' } }
                }
                val oversized = 64 * 1024 * 1024 + 1
                js(scenario, "window.pinnedTest.send($reliableId, 'x'.repeat($oversized))")
                await("Oversized send did not fail explicitly") { hasBridgeEvent(scenario, reliableId, "error") }
                await("Oversized send did not close for resync") { hasBridgeEvent(scenario, reliableId, "close") }
                assertFalse("Oversized send reached the server", host.reliableMessages.any { it.length == oversized })
            }
        }
    }

    @Test fun tokenPairingSavesEncryptedSessionWithoutPlaintextLeak() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.TOKEN).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)

                openAddress(scenario, host.pairingLink)
                confirmFingerprintDialog(host.origin, host.fingerprint)
                waitForPinnedPage(scenario, expectedViewOrigin)
                dismissSaveHostDialogIfShowing()

                assertVirtualOriginAndPersistence(scenario, host.origin, host.fingerprint, expectedViewOrigin)
                assertFalse(dialogShowing(R.id.sign_in_password))
                assertTrue(
                    "Token pairing must authenticate via GET /?t=... (not /healthz?t=...)",
                    host.calls.any { it.method == "GET" && it.path == "/?t=${URLEncoder.encode(TestPinnedTlsHost.DEFAULT_TOKEN, "UTF-8")}" },
                )
                assertFalse(
                    "Token pairing must not use /healthz?t=...",
                    host.calls.any { it.path.startsWith("/healthz?t=") },
                )
                assertFalse("Pairing token leaked in connection preferences", connection.all.toString().contains(TestPinnedTlsHost.DEFAULT_TOKEN))
                assertFalse("Pairing token leaked in plaintext sign_ins", signInPreferences.all.toString().contains(TestPinnedTlsHost.DEFAULT_TOKEN))
                assertTrue("Keystore alias missing for encrypted session", keyStore().containsAlias(SavedSignIns.ALIAS))

                val stored = SavedSignIns(context).readPinnedSession(host.origin, host.fingerprint)
                assertNotNull("Derived pinned session was not stored", stored)
                assertEquals(TestPinnedTlsHost.DEFAULT_COOKIE, stored?.cookieValue)
                assertTrue("Stored session expiry must be in the future", (stored?.expiresAtMs ?: 0L) > System.currentTimeMillis())
                val manifest = jsAsync(scenario, "fetch('/manifest.webmanifest').then(r => r.text())")
                assertFalse("Virtual manifest replayed the pairing token", manifest.contains(TestPinnedTlsHost.DEFAULT_TOKEN))

                // Verify WebSocket works with the token-paired session as well.
                val reliableId = js(scenario, "String(window.pinnedTest.open('reliable'))").trim('"').toInt()
                await("Token-paired reliable socket did not open") {
                    hasBridgeEvent(scenario, reliableId, "open")
                }
            }
        }
    }

    @Test fun samePinRecreationReusesStoredSessionAndPreservesVirtualOriginDraft() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)

                pairWithPassword(scenario, host, expectedViewOrigin)
                js(scenario, "localStorage.setItem('pinned-test-draft', 'persisted pinned draft'); document.querySelector('#draft').value = 'persisted pinned draft';")
                val beforeView = webView(scenario)
                host.clearRecorded()

                scenario.recreate()
                waitForPinnedPage(scenario, expectedViewOrigin)

                assertNotSame("Recreation should create a new WebView", beforeView, webView(scenario))
                assertFalse("Same-pin recreation must not re-prompt fingerprint", dialogWithTitleShowing(FINGERPRINT_DIALOG_TITLE))
                assertFalse("Same-pin recreation must not re-prompt password", dialogShowing(R.id.sign_in_password))
                assertTrue(
                    "Same-pin recreation should authenticate with stored derived session cookie",
                    host.calls.any { it.method == "GET" && it.path == "/" && it.headers["cookie"].orEmpty().contains("${TestPinnedTlsHost.COOKIE_NAME}=${TestPinnedTlsHost.DEFAULT_COOKIE}") },
                )
                assertFalse(
                    "Same-pin recreation must not re-POST /login when stored session is valid",
                    host.calls.any { it.path == "/login" && it.method == "POST" },
                )
                assertEquals("\"persisted pinned draft\"", js(scenario, "document.querySelector('#draft').value"))
                assertEquals(expectedViewOrigin, jsString(scenario, "location.origin"))
            }
        }
    }

    @Test fun bareSavedAddressReconnectsUsingStoredPinWithoutPrompting() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)

                pairWithPassword(scenario, host, expectedViewOrigin)
                host.clearRecorded()

                // Launch a fresh activity instance with remembered origin cleared so we connect explicitly via bare address.
                assertTrue(connection.edit().remove("origin").commit())
                scenario.recreate()
                await("Connection panel did not show after clearing remembered origin") {
                    connectionVisible(scenario)
                }

                openAddress(scenario, host.origin)
                waitForPinnedPage(scenario, expectedViewOrigin)

                assertFalse("Bare reconnect for saved pin must not show fingerprint confirmation", dialogWithTitleShowing(FINGERPRINT_DIALOG_TITLE))
                assertFalse("Bare reconnect with valid stored session must not ask password", dialogShowing(R.id.sign_in_password))
                assertEquals(expectedViewOrigin, jsString(scenario, "location.origin"))
                assertTrue(
                    "Bare saved address must use pinned transport with stored cookie",
                    host.calls.any { it.path == "/" && it.headers["cookie"].orEmpty().contains("${TestPinnedTlsHost.COOKIE_NAME}=${TestPinnedTlsHost.DEFAULT_COOKIE}") },
                )
            }
        }
    }

    @Test fun wrongKeySendsZeroRequestsAndZeroCredentialsAndShowsChangedKeyMessage() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { initialHost ->
            val initialPin = initialHost.fingerprint
            val initialOrigin = initialHost.origin
            val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(initialOrigin, initialPin)

            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                pairWithPassword(scenario, initialHost, expectedViewOrigin)

                // Retire the old client before rebinding the origin, then reconnect with the old pin.
                scenario.close()
                initialHost.rotateKeyOnSameOrigin().use { replacementHost ->
                    assertNotEquals("Replacement key must differ", initialPin, replacementHost.fingerprint)
                    replacementHost.clearRecorded()

                    ActivityScenario.launch(MainActivity::class.java).use { replacementScenario ->
                    openAddress(replacementScenario, initialOrigin)
                    await("Key mismatch failure message did not appear") {
                        replacementScenario.query {
                            it.findViewById<View>(R.id.connection_panel).visibility == View.VISIBLE &&
                                it.findViewById<TextView>(R.id.connection_message).text.toString()
                                    .contains(CHANGED_KEY_MESSAGE_FRAGMENT)
                        }
                    }

                    // Give any stray network task a moment to prove zero bytes reached the replacement.
                    Thread.sleep(250)
                    assertTrue(
                        "Replacement host received HTTP requests despite pin mismatch: ${replacementHost.calls.toList()}",
                        replacementHost.calls.isEmpty(),
                    )
                    assertEquals(
                        "Saved pin must remain unchanged until verified replacement",
                        initialPin,
                        SavedHosts(context).get(initialOrigin)?.tlsFingerprint,
                    )
                    assertNotNull(
                        "Valid saved session for original key must not be wiped by a TLS mismatch",
                        SavedSignIns(context).readPinnedSession(initialOrigin, initialPin),
                    )
                    }
                }
            }
        }
    }

    @Test fun revokedCredentialForgetsSessionAndPromptsForNativeSignIn() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)

                pairWithPassword(scenario, host, expectedViewOrigin)
                assertNotNull(SavedSignIns(context).readPinnedSession(host.origin, host.fingerprint))

                // Revoke the derived cookie on the server side.
                host.activeCookie.set("synthetic-rotated-cookie-after-revoke")
                host.clearRecorded()

                // Trigger an authenticated /healthz probe from the page -> 401 -> native reauth.
                js(scenario, "fetch('/healthz').catch(() => {})")

                await("Revoked credential did not prompt for native password sign-in") {
                    dialogShowing(R.id.sign_in_password)
                }
                assertNull(
                    "Confirmed 401 must delete the revoked pinned session",
                    SavedSignIns(context).readPinnedSession(host.origin, host.fingerprint),
                )
                assertEquals(
                    "Revoked credential must keep the saved pin intact",
                    host.fingerprint,
                    SavedHosts(context).get(host.origin)?.tlsFingerprint,
                )

                // Re-authenticate with the current password and confirm recovery.
                submitPasswordDialog(TestPinnedTlsHost.DEFAULT_PASSWORD)
                waitForPinnedPage(scenario, expectedViewOrigin)
                assertEquals(
                    "synthetic-rotated-cookie-after-revoke",
                    SavedSignIns(context).readPinnedSession(host.origin, host.fingerprint)?.cookieValue,
                )
            }
        }
    }

    @Test fun confirmedKeyReplacementNeverReplaysOldCredentialsAndRetiresOldPin() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD, initialCookie = "old-pin-secret-cookie").use { initialHost ->
            val oldPin = initialHost.fingerprint
            val origin = initialHost.origin
            val oldViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(origin, oldPin)

            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                pairWithPassword(scenario, initialHost, oldViewOrigin)
                assertEquals("old-pin-secret-cookie", SavedSignIns(context).readPinnedSession(origin, oldPin)?.cookieValue)

                scenario.close()
                initialHost.rotateKeyOnSameOrigin(newCookie = "new-pin-secret-cookie").use { replacementHost ->
                    val newPin = replacementHost.fingerprint
                    val newViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(origin, newPin)
                    assertNotEquals(oldPin, newPin)
                    assertNotEquals(oldViewOrigin, newViewOrigin)

                    ActivityScenario.launch(MainActivity::class.java).use { replacementScenario ->
                    openAddress(replacementScenario, replacementHost.pairingLink)
                    confirmFingerprintDialog(origin, newPin)
                    await("Key replacement must require fresh sign-in instead of reusing old session") {
                        dialogShowing(R.id.sign_in_password)
                    }

                    // Before submitting the new password, verify zero requests carried the old cookie.
                    assertFalse(
                        "Old pin's credential was replayed to replacement key",
                        replacementHost.calls.any { it.headers["cookie"].orEmpty().contains("old-pin-secret-cookie") },
                    )

                    submitPasswordDialog(TestPinnedTlsHost.DEFAULT_PASSWORD)
                    waitForPinnedPage(replacementScenario, newViewOrigin)

                    assertFalse(
                        "Old pin's credential was ever sent to replacement host",
                        replacementHost.calls.any { it.headers["cookie"].orEmpty().contains("old-pin-secret-cookie") },
                    )
                    assertEquals(newPin, SavedHosts(context).get(origin)?.tlsFingerprint)
                    assertNull(
                        "Old pin's stored session must be deleted after replacement commits",
                        SavedSignIns(context).readPinnedSession(origin, oldPin),
                    )
                    assertEquals(
                        "new-pin-secret-cookie",
                        SavedSignIns(context).readPinnedSession(origin, newPin)?.cookieValue,
                    )
                    assertEquals(newViewOrigin, jsString(replacementScenario, "location.origin"))
                    }
                }
            }
        }
    }

    @Test fun embeddedFrameCannotUsePinnedSocketBridge() {
        TestPinnedTlsHost(mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val expectedViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)

                pairWithPassword(scenario, host, expectedViewOrigin)
                host.clearRecorded()

                val childResult = js(
                    scenario,
                    """
                    (() => {
                      const frame = document.createElement('iframe');
                      document.body.appendChild(frame);
                      const childWin = frame.contentWindow;
                      let childHasBridge = false;
                      let childPosted = false;
                      try {
                        childHasBridge = typeof childWin.__ompAndroidPinnedSockets !== 'undefined';
                        if (childHasBridge) {
                          childWin.__ompAndroidPinnedSockets.postMessage(JSON.stringify({ op: 'open', id: 99, lane: 'reliable' }));
                          childPosted = true;
                        }
                      } catch (e) {}
                      return JSON.stringify({ childHasBridge, childPosted });
                    })()
                    """.trimIndent(),
                )
                val parsed = JSONObject(JSONObject("{\"v\":$childResult}").getString("v"))
                assertFalse("Embedded frame should not receive bridge access", parsed.getBoolean("childPosted"))

                // Also test a srcdoc iframe attempting to call the bridge if injected.
                js(
                    scenario,
                    """
                    (() => {
                      window.srcdocTried = false;
                      const frame = document.createElement('iframe');
                      frame.srcdoc = '<script>if (window.__ompAndroidPinnedSockets) { window.__ompAndroidPinnedSockets.postMessage(JSON.stringify({op:"open",id:101,lane:"reliable"})); } parent.srcdocTried = true;</script>';
                      document.body.appendChild(frame);
                    })()
                    """.trimIndent(),
                )
                await("srcdoc iframe did not execute") { js(scenario, "window.srcdocTried === true") == "true" }
                Thread.sleep(250)
                assertFalse(
                    "Embedded frame opened a native WebSocket",
                    host.calls.any { it.path == "/ws" },
                )

                // Positive control: main frame bridge still works cleanly.
                val reliableId = js(scenario, "String(window.pinnedTest.open('reliable'))").trim('"').toInt()
                await("Main frame reliable socket did not open after iframe test") {
                    hasBridgeEvent(scenario, reliableId, "open")
                }
            }
        }
    }

    @Test fun crossHostIsolationSeparatesVirtualOriginsCredentialsAndStorage() {
        TestPinnedTlsHost(host = "localhost", mode = TestPinnedTlsHost.AuthMode.PASSWORD, initialCookie = "host-a-cookie").use { hostA ->
            TestPinnedTlsHost(host = "127.0.0.1", mode = TestPinnedTlsHost.AuthMode.PASSWORD, initialCookie = "host-b-cookie").use { hostB ->
                ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                    requireArrayBufferSupport(scenario)
                    val originA = hostA.origin
                    val originB = hostB.origin
                    val viewOriginA = TestPinnedTlsHost.expectedVirtualOrigin(originA, hostA.fingerprint)
                    val viewOriginB = TestPinnedTlsHost.expectedVirtualOrigin(originB, hostB.fingerprint)
                    assertNotEquals(viewOriginA, viewOriginB)

                    pairWithPassword(scenario, hostA, viewOriginA)
                    js(scenario, "localStorage.setItem('host-secret', 'only-for-A'); localStorage.setItem('pinned-test-draft', 'draft-A');")

                    pairWithPassword(scenario, hostB, viewOriginB)
                    assertEquals("null", js(scenario, "localStorage.getItem('host-secret')"))
                    assertEquals("null", js(scenario, "localStorage.getItem('pinned-test-draft')"))
                    js(scenario, "localStorage.setItem('host-secret', 'only-for-B');")

                    // Direct fetch to host A's upstream or virtual origin from host B must not reach the network.
                    val hostAHealthRequests = hostA.calls.count { it.path == "/healthz" }
                    val directUpstreamBlocked = jsAsync(
                        scenario,
                        "fetch(${JSONObject.quote("$originA/healthz")}).then(r => 'status:' + r.status, () => 'blocked')",
                    )
                    assertNotEquals("\"status:200\"", directUpstreamBlocked)
                    assertEquals("Host B's document reached Host A directly", hostAHealthRequests,
                        hostA.calls.count { it.path == "/healthz" })

                    // Neither host ever saw the other's credential.
                    assertFalse(
                        "Host B received Host A's credential",
                        hostB.calls.any { it.headers["cookie"].orEmpty().contains("host-a-cookie") },
                    )
                    assertFalse(
                        "Host A received Host B's credential",
                        hostA.calls.any { it.headers["cookie"].orEmpty().contains("host-b-cookie") },
                    )

                    // Stored sessions are isolated per (origin, pin).
                    assertEquals("host-a-cookie", SavedSignIns(context).readPinnedSession(originA, hostA.fingerprint)?.cookieValue)
                    assertEquals("host-b-cookie", SavedSignIns(context).readPinnedSession(originB, hostB.fingerprint)?.cookieValue)
                    assertNull(SavedSignIns(context).readPinnedSession(originA, hostB.fingerprint))
                    assertNull(SavedSignIns(context).readPinnedSession(originB, hostA.fingerprint))
                }
            }
        }
    }

    @Test fun missingMarkerFailsClosedWithoutFallbackOrSaving() {
        TestPinnedTlsHost(
            mode = TestPinnedTlsHost.AuthMode.PASSWORD,
            initialMarkerEnabled = false,
        ).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)

                openAddress(scenario, host.pairingLink)
                confirmFingerprintDialog(host.origin, host.fingerprint)
                submitPasswordDialog(TestPinnedTlsHost.DEFAULT_PASSWORD)

                await("Missing marker error message did not appear") {
                    scenario.query {
                        it.findViewById<View>(R.id.connection_panel).visibility == View.VISIBLE &&
                            it.findViewById<TextView>(R.id.connection_message).text.toString()
                                .contains(MARKER_MISSING_MESSAGE_FRAGMENT)
                    }
                }
                scenario.onActivity {
                    assertNull("Missing-marker failure must not mount a fallback WebView", it.findViewById<WebView>(R.id.remote_webview))
                }
                assertNull("Missing-marker host must not be saved", SavedHosts(context).get(host.origin))
                assertNull(
                    "Missing-marker host must not persist a pinned session",
                    SavedSignIns(context).readPinnedSession(host.origin, host.fingerprint),
                )
            }
        }
    }

    @Test fun malformedSavedPinBlocksBareReconnectButConfirmedLinkReplacesIt() {
        TestPinnedTlsHost(host = "localhost", mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val viewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)
                pairWithPassword(scenario, host, viewOrigin)
                val originalCookie = host.activeCookie.get()
                val rows = JSONArray(connection.getString(SavedHosts.KEY, "[]"))
                assertEquals(1, rows.length())
                rows.getJSONObject(0).put("tlsFingerprint", JSONObject.NULL)
                assertTrue(connection.edit().putString(SavedHosts.KEY, rows.toString()).commit())

                val callsBeforeBare = host.calls.size
                openAddress(scenario, host.origin)
                await("Malformed saved pin did not block bare reconnect") {
                    scenario.query {
                        it.findViewById<TextView>(R.id.connection_message).text.toString()
                            .contains("saved desktop fingerprint is invalid")
                    }
                }
                assertEquals("Malformed bare reconnect reached the host", callsBeforeBare, host.calls.size)

                host.clearRecorded()
                host.activeCookie.set("replacement-after-malformed-pin")
                openAddress(scenario, host.pairingLink)
                confirmFingerprintDialog(host.origin, host.fingerprint)
                submitPasswordDialog(host.password.get())
                waitForPinnedPage(scenario, viewOrigin)
                assertEquals(host.fingerprint, SavedHosts(context).get(host.origin)?.tlsFingerprint)
                assertEquals("replacement-after-malformed-pin",
                    SavedSignIns(context).readPinnedSession(host.origin, host.fingerprint)?.cookieValue)
                val firstCandidateRequest = host.calls.first()
                assertFalse("Malformed row replayed the old pinned credential",
                    firstCandidateRequest.headers["cookie"].orEmpty().contains(originalCookie))
            }
        }
    }

    @Test fun emptyPasswordSubmissionKeepsCandidateAndPromptAlive() {
        TestPinnedTlsHost(host = "localhost", mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { host ->
            ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                requireArrayBufferSupport(scenario)
                val viewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(host.origin, host.fingerprint)
                openAddress(scenario, host.pairingLink)
                confirmFingerprintDialog(host.origin, host.fingerprint)
                await("Native password dialog did not appear") { dialogShowing(R.id.sign_in_password) }
                clickDialogButton(context.getString(R.string.sign_in_confirm))
                assertTrue("Empty submit dismissed the password prompt", dialogShowing(R.id.sign_in_password))
                assertTrue("Empty submit sent a password", host.calls.none { it.path == "/login" })
                assertTrue("Empty submit closed the connection panel", connectionVisible(scenario))
                submitPasswordDialog(host.password.get())
                waitForPinnedPage(scenario, viewOrigin)
            }
        }
    }

    @Test fun retainedView401DoesNotInvalidateNewerCandidate() {
        TestPinnedTlsHost(host = "localhost", mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { activeHost ->
            TestPinnedTlsHost(host = "127.0.0.1", mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { candidateHost ->
                ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                    requireArrayBufferSupport(scenario)
                    val activeViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(activeHost.origin, activeHost.fingerprint)
                    val candidateViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(candidateHost.origin, candidateHost.fingerprint)
                    pairWithPassword(scenario, activeHost, activeViewOrigin)
                    val reliableId = js(scenario, "String(window.pinnedTest.open('reliable'))").trim('"').toInt()
                    await("Old reliable lane did not open") { hasBridgeEvent(scenario, reliableId, "open") }
                    val framesId = js(scenario, "String(window.pinnedTest.open('frames', ${JSONObject.quote(TestPinnedTlsHost.DEFAULT_FRAME_KEY)}))")
                        .trim('"').toInt()
                    await("Old frames lane did not open") { hasBridgeEvent(scenario, framesId, "open") }

                    candidateHost.responseDelayMs.set(1000)
                    openAddress(scenario, candidateHost.pairingLink)
                    confirmFingerprintDialog(candidateHost.origin, candidateHost.fingerprint)
                    await("Candidate bootstrap did not reach the delayed host") {
                        candidateHost.calls.any { it.method == "GET" && it.path == "/" }
                    }
                    activeHost.activeCookie.set("revoked-during-candidate")
                    val status = jsAsync(scenario, "fetch('/healthz').then(r => String(r.status))")
                    assertEquals("\"401\"", status)
                    assertNull("Confirmed 401 kept the revoked stored credential",
                        SavedSignIns(context).readPinnedSession(activeHost.origin, activeHost.fingerprint))
                    await("Revoked reliable lane was not closed") { hasBridgeEvent(scenario, reliableId, "close") }
                    await("Revoked frames lane was not closed") { hasBridgeEvent(scenario, framesId, "close") }
                    js(scenario, "window.pinnedTest.send($reliableId, 'revoked-must-not-send')")
                    assertFalse("Revoked lane reached the host", activeHost.reliableMessages.contains("revoked-must-not-send"))

                    submitPasswordDialog(candidateHost.password.get())
                    waitForPinnedPage(scenario, candidateViewOrigin)
                    assertEquals(candidateHost.fingerprint, SavedHosts(context).get(candidateHost.origin)?.tlsFingerprint)
                    assertNotNull(SavedSignIns(context).readPinnedSession(candidateHost.origin, candidateHost.fingerprint))
                }
            }
        }
    }

    @Test fun candidateCancelAndFailurePreserveCurrentViewAndSavedRecord() {
        TestPinnedTlsHost(host = "localhost", mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { activeHost ->
            TestPinnedTlsHost(host = "127.0.0.1", mode = TestPinnedTlsHost.AuthMode.PASSWORD).use { candidateHost ->
                ActivityScenario.launch(MainActivity::class.java).use { scenario ->
                    requireArrayBufferSupport(scenario)
                    val activeViewOrigin = TestPinnedTlsHost.expectedVirtualOrigin(activeHost.origin, activeHost.fingerprint)

                    pairWithPassword(scenario, activeHost, activeViewOrigin)
                    js(scenario, "document.querySelector('#draft').value = 'keep-active-pinned-draft';")
                    val originalView = webView(scenario)

                    // 1) Candidate fingerprint dialog cancelled -> zero requests to candidate, current view preserved.
                    openAddress(scenario, candidateHost.pairingLink)
                    await("Verify desktop fingerprint dialog did not appear") {
                        dialogWithTitleShowing(FINGERPRINT_DIALOG_TITLE)
                    }
                    clickDialogButton(context.getString(R.string.dialog_cancel))
                    await("Fingerprint dialog did not close") {
                        !dialogWithTitleShowing(FINGERPRINT_DIALOG_TITLE)
                    }
                    Thread.sleep(200)
                    assertTrue("Cancelled candidate was contacted", candidateHost.calls.isEmpty())
                    assertNull("Cancelled candidate was saved", SavedHosts(context).get(candidateHost.origin))
                    assertEquals(activeHost.fingerprint, SavedHosts(context).get(activeHost.origin)?.tlsFingerprint)

                    // Return to current view and verify exact same WebView + unsent DOM.
                    scenario.onActivity {
                        assertEquals(View.VISIBLE, it.findViewById<View>(R.id.resume_current_view).visibility)
                        assertTrue(it.findViewById<Button>(R.id.resume_current_view).performClick())
                    }
                    await("Connection panel did not hide on resume") { !connectionVisible(scenario) }
                    assertSame("Cancelled candidate replaced current WebView", originalView, webView(scenario))
                    assertEquals("\"keep-active-pinned-draft\"", js(scenario, "document.querySelector('#draft').value"))

                    // 2) Candidate confirmed with wrong fingerprint -> fails cleanly, preserves active view & record.
                    val wrongFp = TestPinnedTlsHost.spkiFingerprint(TestPinnedTlsHost.createCertificate("127.0.0.1"))
                    openAddress(scenario, candidateHost.pairingLinkWith(fp = wrongFp, tokenValue = null))
                    confirmFingerprintDialog(candidateHost.origin, wrongFp)
                    await("Failed candidate did not show failure message") {
                        scenario.query {
                            it.findViewById<View>(R.id.connection_panel).visibility == View.VISIBLE &&
                                it.findViewById<TextView>(R.id.connection_message).text.toString()
                                    .contains(CHANGED_KEY_MESSAGE_FRAGMENT)
                        }
                    }
                    assertTrue("Wrong-key candidate received HTTP requests", candidateHost.calls.isEmpty())
                    assertNull("Failed candidate was saved", SavedHosts(context).get(candidateHost.origin))
                    assertEquals(activeHost.fingerprint, SavedHosts(context).get(activeHost.origin)?.tlsFingerprint)

                    scenario.onActivity {
                        assertEquals(View.VISIBLE, it.findViewById<View>(R.id.resume_current_view).visibility)
                        assertTrue(it.findViewById<Button>(R.id.resume_current_view).performClick())
                    }
                    await("Connection panel did not hide after failed candidate") { !connectionVisible(scenario) }
                    assertSame("Failed candidate replaced current WebView", originalView, webView(scenario))
                    assertEquals("\"keep-active-pinned-draft\"", js(scenario, "document.querySelector('#draft').value"))
                    assertEquals(activeViewOrigin, jsString(scenario, "location.origin"))
                }
            }
        }
    }

    private fun pairWithPassword(
        scenario: ActivityScenario<MainActivity>,
        host: TestPinnedTlsHost,
        expectedViewOrigin: String,
    ) {
        openAddress(scenario, host.pairingLink)
        confirmFingerprintDialog(host.origin, host.fingerprint)
        submitPasswordDialog(host.password.get())
        waitForPinnedPage(scenario, expectedViewOrigin)
        dismissSaveHostDialogIfShowing()
    }

    private fun assertVirtualOriginAndPersistence(
        scenario: ActivityScenario<MainActivity>,
        upstreamOrigin: String,
        fingerprint: String,
        expectedViewOrigin: String,
    ) {
        assertTrue(
            "Virtual origin shape mismatch: $expectedViewOrigin",
            VIRTUAL_ORIGIN_REGEX.matches(expectedViewOrigin),
        )
        assertEquals(expectedViewOrigin, jsString(scenario, "location.origin"))
        assertEquals(
            "Persisted remembered origin must be upstream origin, never virtual origin",
            upstreamOrigin,
            connection.getString("origin", null),
        )
        val saved = SavedHosts(context).get(upstreamOrigin)
        assertNotNull("Upstream origin was not saved", saved)
        assertEquals(upstreamOrigin, saved?.origin)
        assertEquals(fingerprint, saved?.tlsFingerprint)
        assertFalse(
            "Virtual origin must never be persisted in connection preferences",
            connection.all.toString().contains(".invalid"),
        )
        scenario.onActivity { activity ->
            val url = activity.findViewById<WebView>(R.id.remote_webview)?.url
            assertNotNull(url)
            assertTrue("WebView URL should be on virtual origin: $url", url!!.startsWith("$expectedViewOrigin/"))
        }
    }

    private fun requireArrayBufferSupport(scenario: ActivityScenario<MainActivity>) {
        var supported = false
        scenario.onActivity {
            supported = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
                WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
        }
        assumeTrue("Test device WebView lacks required WebMessage ArrayBuffer support", supported)
    }

    private fun resetState() {
        assertTrue(connection.edit().clear().commit())
        assertTrue(signInPreferences.edit().clear().commit())
        keyStore().let { if (it.containsAlias(SavedSignIns.ALIAS)) it.deleteEntry(SavedSignIns.ALIAS) }
        val done = CountDownLatch(1)
        instrumentation.runOnMainSync {
            CookieManager.getInstance().removeAllCookies {
                CookieManager.getInstance().flush()
                done.countDown()
            }
        }
        assertTrue("Cookies were not removed", done.await(5, TimeUnit.SECONDS))
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun showPanel(scenario: ActivityScenario<MainActivity>) {
        if (connectionVisible(scenario)) return
        scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
        await("Connection panel did not open") { connectionVisible(scenario) }
    }

    private fun openAddress(scenario: ActivityScenario<MainActivity>, address: String) {
        showPanel(scenario)
        scenario.onActivity {
            it.findViewById<EditText>(R.id.host_address).setText(address)
            it.findViewById<Button>(R.id.connect_host).performClick()
        }
    }

    private fun confirmFingerprintDialog(origin: String, fingerprint: String) {
        await("Verify desktop fingerprint dialog did not appear") {
            onMain {
                windowRoots().any { root ->
                    findView(root) { it is TextView && it.text.toString() == FINGERPRINT_DIALOG_TITLE } != null &&
                        findView(root) {
                            it is TextView && it.text.toString().contains(origin) && it.text.toString().contains(fingerprint)
                        } != null
                }
            }
        }
        clickDialogButton(TRUST_KEY_BUTTON)
    }

    private fun submitPasswordDialog(password: String) {
        await("Native password dialog did not appear") {
            dialogShowing(R.id.sign_in_password)
        }
        await("Could not submit native password dialog") {
            onMain {
                val root = windowRoots().firstOrNull { it.findViewById<View>(R.id.sign_in_password)?.isShown == true }
                    ?: return@onMain false
                root.findViewById<EditText>(R.id.sign_in_password).setText(password)
                root.findViewById<Button>(android.R.id.button1).performClick()
            }
        }
    }

    private fun dismissSaveHostDialogIfShowing() {
        val label = context.getString(R.string.save_host_default)
        val deadline = SystemClock.uptimeMillis() + 1500
        while (SystemClock.uptimeMillis() < deadline) {
            val clicked = onMain {
                windowRoots()
                    .mapNotNull { it.findViewById<View>(android.R.id.button2) as? Button }
                    .firstOrNull { it.isShown && it.text.toString() == label }
                    ?.performClick() == true
            }
            if (clicked) {
                await("Save-host dialog did not close") {
                    !onMain {
                        windowRoots()
                            .mapNotNull { it.findViewById<View>(android.R.id.button2) as? Button }
                            .any { it.isShown && it.text.toString() == label }
                    }
                }
                return
            }
            Thread.sleep(50)
        }
    }

    private fun waitForPinnedPage(scenario: ActivityScenario<MainActivity>, expectedViewOrigin: String) {
        await("Pinned document at $expectedViewOrigin did not load") {
            probe(
                scenario,
                "window.ready === true && document.readyState === 'complete' && location.origin === ${JSONObject.quote(expectedViewOrigin)} && !!document.querySelector('#signed-in')",
            ) == "true"
        }
    }

    private fun hasBridgeEvent(scenario: ActivityScenario<MainActivity>, id: Int, event: String): Boolean {
        val raw = probe(scenario, "JSON.stringify(window.pinnedTest.events)") ?: return false
        val json = JSONObject("{\"v\":$raw}").optString("v", "[]")
        val array = JSONArray(json)
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            if (item.optInt("id", -1) == id && item.optString("event") == event) return true
        }
        return false
    }

    private fun hasBridgeTextContaining(scenario: ActivityScenario<MainActivity>, id: Int, needle: String): Boolean {
        val raw = probe(scenario, "JSON.stringify(window.pinnedTest.events)") ?: return false
        val json = JSONObject("{\"v\":$raw}").optString("v", "[]")
        val array = JSONArray(json)
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            if (item.optInt("id", -1) == id && item.optString("event") == "text" && item.optString("text").contains(needle)) {
                return true
            }
        }
        return false
    }

    private fun binaryBytesFor(scenario: ActivityScenario<MainActivity>, id: Int): List<Int>? {
        val raw = probe(scenario, "JSON.stringify(window.pinnedTest.binaries)") ?: return null
        val json = JSONObject("{\"v\":$raw}").optString("v", "[]")
        val array = JSONArray(json)
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            if (item.optInt("id", -1) == id) {
                val bytes = item.optJSONArray("bytes") ?: return null
                return List(bytes.length()) { idx -> bytes.getInt(idx) }
            }
        }
        return null
    }

    private fun jsAsync(scenario: ActivityScenario<MainActivity>, promiseExpr: String): String {
        val token = "pinnedAsync_${System.nanoTime()}"
        val key = JSONObject.quote(token)
        js(
            scenario,
            """
            window[$key] = { done: false, value: null };
            Promise.resolve().then(() => $promiseExpr).then(
              v => { window[$key] = { done: true, value: v }; },
              e => { window[$key] = { done: true, value: 'ERROR:' + String(e) }; }
            );
            """.trimIndent(),
        )
        await("Async JS promise did not settle: $promiseExpr") {
            probe(scenario, "window[$key]?.done === true") == "true"
        }
        return js(scenario, "window[$key].value")
    }

    private fun connectionVisible(scenario: ActivityScenario<MainActivity>): Boolean =
        scenario.query { it.findViewById<View>(R.id.connection_panel).visibility == View.VISIBLE }

    private fun webView(scenario: ActivityScenario<MainActivity>): WebView =
        checkNotNull(scenario.query { it.findViewById<WebView>(R.id.remote_webview) }) { "No active WebView" }

    private fun windowRoots(): List<View> = WindowInspector.getGlobalWindowViews().filter { it.isShown }

    private fun dialogShowing(field: Int): Boolean = onMain {
        windowRoots().any { root -> root.findViewById<View>(field)?.isShown == true }
    }

    private fun dialogWithTitleShowing(title: String): Boolean = onMain {
        windowRoots().any { root ->
            findView(root) { it is TextView && it.isShown && it.text.toString() == title } != null
        }
    }

    private fun clickDialogButton(text: String) = await("Dialog button '$text' did not appear") {
        onMain {
            windowRoots().firstNotNullOfOrNull { root ->
                findView(root) { it is Button && it.isShown && it.id in DIALOG_BUTTONS && it.text.toString() == text }
            }?.performClick() == true
        }
    }

    private fun findView(view: View, match: (View) -> Boolean): View? {
        if (match(view)) return view
        if (view is ViewGroup) {
            for (index in 0 until view.childCount) {
                findView(view.getChildAt(index), match)?.let { return it }
            }
        }
        return null
    }

    private fun <T> onMain(block: () -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching(block) }
        return checkNotNull(result).getOrThrow()
    }

    private fun <T> ActivityScenario<MainActivity>.query(block: (MainActivity) -> T): T {
        var result: Result<T>? = null
        onActivity { result = runCatching { block(it) } }
        return checkNotNull(result).getOrThrow()
    }

    private fun probe(scenario: ActivityScenario<MainActivity>, script: String, timeoutMs: Long = 1000): String? {
        val done = CountDownLatch(1)
        var result: String? = null
        var started = false
        scenario.onActivity {
            val view = it.findViewById<WebView>(R.id.remote_webview) ?: return@onActivity
            started = true
            view.evaluateJavascript(script) { value ->
                result = value
                done.countDown()
            }
        }
        return if (started && done.await(timeoutMs, TimeUnit.MILLISECONDS)) result else null
    }

    private fun js(scenario: ActivityScenario<MainActivity>, script: String): String =
        checkNotNull(probe(scenario, script, 5000)) { "JavaScript callback timed out" }

    private fun jsString(scenario: ActivityScenario<MainActivity>, script: String): String =
        JSONObject("{\"value\":${js(scenario, script)}}").getString("value")

    private fun await(message: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(50)
        }
        assertTrue(message, condition())
    }

    private companion object {
        const val FINGERPRINT_DIALOG_TITLE = "Verify desktop fingerprint"
        const val TRUST_KEY_BUTTON = "Trust this key"
        const val CHANGED_KEY_MESSAGE_FRAGMENT = "Desktop fingerprint changed"
        const val MARKER_MISSING_MESSAGE_FRAGMENT = "Update omp-ui on this desktop to use Android certificate pairing"
        val VIRTUAL_ORIGIN_REGEX = Regex("^https://omp-[0-9a-f]{48}\\.invalid$")
        val DIALOG_BUTTONS = setOf(android.R.id.button1, android.R.id.button2, android.R.id.button3)
    }
}
