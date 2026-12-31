package ai.lankford.ompui.android

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.text.InputFilter
import android.text.InputType
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.inputmethod.InputMethodManager
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.HttpAuthHandler
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.edit
import androidx.core.graphics.ColorUtils
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import java.io.ByteArrayInputStream
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

class MainActivity : ComponentActivity() {
    private lateinit var root: LinearLayout
    private lateinit var content: FrameLayout
    private lateinit var progress: ProgressBar
    private lateinit var connection: ScrollView
    private lateinit var address: EditText
    private lateinit var formMessage: TextView
    private lateinit var resume: Button
    private lateinit var scanQr: Button
    private lateinit var clearData: Button
    private lateinit var savedHeading: TextView
    private lateinit var savedList: LinearLayout
    private lateinit var switcher: FrameLayout
    private lateinit var switcherList: LinearLayout
    private lateinit var qrScanner: QrScannerOverlay
    private val cameraPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
        ::onCameraPermissionResult,
    )
    @Volatile private var clearingData = false
    private lateinit var downloads: WebDownloads
    private var fold: FoldingFeature? = null
    private var pendingFiles: ValueCallback<Array<Uri>>? = null
    private var fileOrigin: String? = null
    private val preferences by lazy { getSharedPreferences("connection", MODE_PRIVATE) }

    private inner class HostView(
        val origin: String,
        token: String?,
        val tlsFingerprint: String? = null,
        @Volatile var transport: PinnedHostTransport? = null,
        @Volatile var session: PinnedSession? = null,
        var bootstrapHtml: String? = null,
        val openQueue: Boolean = false,
    ) {
        val viewOrigin = tlsFingerprint?.let { pinnedViewOrigin(origin, it) } ?: origin
        val view: WebView = createWebView(this)
        var socketBridge: PinnedSocketBridge? = null
        @Volatile var closed = false          // read by shouldInterceptRequest on a WebView thread
        var background: Int? = null           // the host's last trusted canvas color
        var failed = false                    // a failure surface was shown for this view
        var loadError = false                 // the current main-frame load reported an error
        var everLoaded = false                // a successful trusted page finished at least once
        var savePrompted = false
        var autoSignInTried = false
        var pendingToken: String? = token     // saved only once the host proves it accepted it
        var discoveryAfterReject = false
        var passwordAttempted = false
        var needsReauthentication = false
        var shownAtMs = 0L

        init {
            if (tlsFingerprint != null) {
                socketBridge = PinnedSocketBridge(
                    view, viewOrigin,
                    ownsView = { hosts[origin] === this && !closed && !clearingData },
                    transport = { transport },
                    credential = { pinnedCredential(this) },
                    onUnauthorized = { reauthenticatePinned(this, confirmed = true) },
                    onTransportFailure = { pinnedTransportFailed(this, it) },
                ).also { it.install() }
            }
        }
    }
    private enum class Reason { LOGIN_PAGE, UNAUTHORIZED }
    private val hosts = LinkedHashMap<String, HostView>()   // main thread only
    private val pinnedAttempts = LinkedHashMap<String, HostView>() // uncommitted candidates, main thread only
    @Volatile private var active: HostView? = null
    private val webView: WebView? get() = active?.view
    private val trustedOrigin: String? get() = active?.viewOrigin
    internal val activeHostBackground: Int? get() = active?.background
    private val savedHosts by lazy { SavedHosts(this) }
    private val signIns by lazy { SavedSignIns(this) }
    private val alerts by lazy { AgentAlerts(this) }
    private var permissionHost: AlertHost? = null
    private var retryQueue: AlertHost? = null
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission(), ::onAlertPermissionResult)
    private val signInWorker = Executors.newSingleThreadExecutor()
    private val pinnedWorker = Executors.newSingleThreadExecutor()

    private val filePicker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val callback = pendingFiles
        pendingFiles = null
        val stillTrusted = fileOrigin == trustedOrigin && HostPolicy.isTrusted(webView?.url, trustedOrigin)
        fileOrigin = null
        val uris = if (result.resultCode == RESULT_OK && stillTrusted) {
            val data = result.data
            val values = data?.clipData?.let { clip -> (0 until clip.itemCount).map { clip.getItemAt(it).uri } }
                ?: listOfNotNull(data?.data)
            values.filter { it.scheme == "content" }.distinct().take(32).toTypedArray()
        } else null
        callback?.onReceiveValue(uris?.takeIf { it.isNotEmpty() })
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        buildChrome()
        downloads = WebDownloads(
            this, { webView }, { trustedOrigin }, ::notice,
            pinnedUpstreamOrigin = { active?.origin?.takeIf { active?.tlsFingerprint != null } },
            pinnedOwner = {
                val host = active
                val transport = host?.transport
                val credential = host?.let { pinnedCredential(it) }
                if (host != null && transport != null && credential != null) {
                    PinnedDownloadOwner(
                        transport, credential,
                        onFailure = { error -> pinnedTransportFailed(host, error) },
                        onUnauthorized = { reauthenticatePinned(host, confirmed = true) },
                    )
                } else null
            },
        )
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = handleBack()
        })
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                WindowInfoTracker.getOrCreate(this@MainActivity).windowLayoutInfo(this@MainActivity).collect { info ->
                    fold = info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull {
                        it.isSeparating && it.orientation == FoldingFeature.Orientation.VERTICAL &&
                            it.state != FoldingFeature.State.FLAT
                    }
                    publishViewport()
                }
            }
        }
        val pendingClear = preferences.getBoolean(LocalDataClearer.PENDING, false)
        lifecycleScope.launch {
            LocalDataClearer.state.collect { state ->
                when (state) {
                    LocalDataClearer.State.CLEARING -> showDataClearing()
                    LocalDataClearer.State.COMPLETE -> finishDataClearing()
                    LocalDataClearer.State.FAILED -> {
                        showDataClearing()
                        clearData.isEnabled = true
                        formMessage.setText(R.string.clear_saved_hosts_failed)
                    }
                    LocalDataClearer.State.READY -> Unit
                }
            }
        }
        if (pendingClear || LocalDataClearer.state.value == LocalDataClearer.State.CLEARING) {
            showDataClearing()
            startDataClearing()
        } else {
            alerts.restore()
            // Restore before ActivityResultRegistry delivers a pending result at STARTED. Never re-launch the request.
            savedInstanceState?.getString(ALERT_PERMISSION_HOST)?.let { key ->
                permissionHost = AlertHost.find(key, savedHosts.all())?.takeUnless(alerts::enabled)
            }
            val remembered = preferences.getString("origin", "") ?: ""
            if (savedInstanceState == null) openNotification(intent)
            else if (savedInstanceState.getBoolean("connected") && remembered.isNotBlank()) {
                runCatching { HostPolicy.endpoint(remembered) }.onSuccess { open(it, savedInstanceState.getBoolean("queue")) }
            }
        }
        refreshHostLists()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openNotification(intent)
    }

    private fun openNotification(intent: Intent) {
        if (clearingData) return
        val host = alerts.queueHost(intent) ?: return
        showConnection()
        open(HostPolicy.endpoint(host.origin), openQueue = true)
    }

    private fun buildChrome() {
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(BACKGROUND)
            isSaveEnabled = false
        }
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            visibility = View.GONE
        }
        root.addView(progress, LinearLayout.LayoutParams(-1, dp(2)))
        content = FrameLayout(this)
        root.addView(content, LinearLayout.LayoutParams(-1, 0, 1f))
        buildConnectionForm()
        buildSwitcher()
        qrScanner = QrScannerOverlay(this, ::onScannedEndpoint, ::refreshSystemBars)
        content.addView(qrScanner.view, FrameLayout.LayoutParams(-1, -1))
        setContentView(root)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            insets
        }
        ViewCompat.requestApplyInsets(root)
        refreshSystemBars()
    }

    private fun refreshSystemBars() {
        val host = active
        val qrOpen = ::qrScanner.isInitialized && qrScanner.isOpen
        val background = if (qrOpen || connection.isVisible || switcher.isVisible || clearingData ||
            host == null || host.failed) {
            BACKGROUND
        } else host.background ?: BACKGROUND
        applyChromeBackground(background)
    }

    private fun applyChromeBackground(color: Int) {
        val opaqueColor = ColorUtils.setAlphaComponent(color, 255)
        root.setBackgroundColor(opaqueColor)
        window.setBackgroundDrawable(ColorDrawable(opaqueColor))
        val luminance = ColorUtils.calculateLuminance(opaqueColor)
        val darkIcons = (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05)
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = darkIcons
            isAppearanceLightNavigationBars = darkIcons
        }
    }

    private fun buildConnectionForm() {
        connection = ScrollView(this).apply {
            id = R.id.connection_panel
            setBackgroundColor(BACKGROUND)
            isFillViewport = true
            isSaveEnabled = false
        }
        val centered = FrameLayout(this)
        val form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(24), dp(28), dp(24), dp(24))
        }
        form.addView(text("Connect to your host", 28).apply { setTypeface(typeface, Typeface.BOLD) })
        form.addView(text("Use the remote address shown by omp-ui on your computer. Sessions and processes stay on that host.", 16), spaced())
        savedHeading = heading(getString(R.string.saved_hosts_heading)).apply { visibility = View.GONE }
        form.addView(savedHeading, spaced(24))
        savedList = LinearLayout(this).apply {
            id = R.id.saved_hosts_list
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        form.addView(savedList, spaced(10))
        resume = button("Return to current view") { hideConnection() }.apply {
            id = R.id.resume_current_view
            visibility = View.GONE
        }
        form.addView(resume, spaced(12))
        form.addView(heading(getString(R.string.add_host_heading)), spaced(24))
        form.addView(text("Host address or pairing link", 14), spaced(10))
        address = EditText(this).apply {
            id = R.id.host_address
            hint = getString(R.string.host_address_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setTextColor(FOREGROUND)
            setHintTextColor(MUTED)
            textSize = 16f
            setSingleLine(true)
            isSaveEnabled = false
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_GO
            setOnEditorActionListener { _, action, _ ->
                if (action == android.view.inputmethod.EditorInfo.IME_ACTION_GO) { requestConnect(); true } else false
            }
        }
        form.addView(address, spaced(6))
        form.addView(text("HTTP is unencrypted. On an untrusted network, others may read your sign-in, prompts, and responses. Use a trusted LAN, NetBird, or HTTPS. Never expose this host directly to the public internet.", 14).apply {
            setTextColor(WARNING)
        }, spaced(18))
        formMessage = text(getString(R.string.connection_intro_message), 14).apply {
            id = R.id.connection_message
        }
        form.addView(formMessage, spaced(18))
        scanQr = button(getString(R.string.scan_qr_code), ::requestQrScan).apply { id = R.id.scan_qr_code }
        form.addView(scanQr, spaced(18))
        form.addView(button("Connect", ::requestConnect).apply { id = R.id.connect_host }, spaced(12))
        clearData = button(getString(R.string.clear_saved_hosts), ::confirmDataClearing).apply { id = R.id.clear_saved_hosts }
        form.addView(clearData, spaced(18))
        form.addView(text("NetBird: use your host's private DNS name or IP. For adb reverse, use http://localhost:PORT after forwarding that port.", 13).apply {
            setTextColor(MUTED)
        }, spaced(20))
        centered.addView(form, FrameLayout.LayoutParams(-1, -2, Gravity.CENTER_HORIZONTAL))
        centered.addOnLayoutChangeListener { _, left, _, right, _, _, _, _, _ ->
            val desired = minOf(right - left, dp(560))
            if (form.layoutParams.width != desired) form.layoutParams = (form.layoutParams as FrameLayout.LayoutParams).apply { width = desired }
        }
        connection.addView(centered)
        content.addView(connection, FrameLayout.LayoutParams(-1, -1))
    }

    /** Drawn above every WebView and the panel; opened only by the trusted host-connection link. */
    private fun buildSwitcher() {
        switcher = FrameLayout(this).apply {
            id = R.id.host_switcher
            visibility = View.GONE
            isSaveEnabled = false
        }
        switcher.addView(View(this).apply {
            setBackgroundColor(SCRIM)
            setOnClickListener { hideSwitcher() }
        }, FrameLayout.LayoutParams(-1, -1))
        val corner = dp(14).toFloat()
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            isClickable = true
            setPadding(dp(20), dp(18), dp(20), dp(16))
            background = GradientDrawable().apply {
                setColor(BACKGROUND)
                cornerRadii = floatArrayOf(corner, corner, corner, corner, 0f, 0f, 0f, 0f)
            }
        }
        card.addView(heading(getString(R.string.host_switcher_title)))
        switcherList = LinearLayout(this).apply {
            id = R.id.host_switcher_list
            orientation = LinearLayout.VERTICAL
        }
        val list = object : ScrollView(this) {
            override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
                // The sheet fills content; its own height is still 0 during the first measure after GONE.
                val cap = (content.height * 0.7f).toInt()
                if (cap <= 0) return super.onMeasure(widthMeasureSpec, heightMeasureSpec)
                val mode = View.MeasureSpec.getMode(heightMeasureSpec)
                val limit = if (mode == View.MeasureSpec.UNSPECIFIED) cap else minOf(cap, View.MeasureSpec.getSize(heightMeasureSpec))
                super.onMeasure(widthMeasureSpec, View.MeasureSpec.makeMeasureSpec(limit, View.MeasureSpec.AT_MOST))
            }
        }
        list.isSaveEnabled = false
        list.addView(switcherList)
        card.addView(list, spaced(12))
        card.addView(button(getString(R.string.manage_hosts)) { hideSwitcher(); showConnection() }.apply { id = R.id.manage_hosts }, spaced(12))
        switcher.addView(card, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        content.addView(switcher, FrameLayout.LayoutParams(-1, -1))
    }

    private fun requestConnect() {
        if (clearingData) return
        val endpoint = try {
            HostPolicy.endpoint(address.text.toString())
        } catch (error: IllegalArgumentException) {
            address.error = error.message
            return
        }
        address.setText(endpoint.origin)
        val retry = retryQueue
        open(endpoint, openQueue = retry != null && endpoint.origin == retry.origin && endpoint.token == null &&
            endpoint.tlsFingerprint == null && savedHosts.get(endpoint.origin)?.tlsFingerprint == retry.pin)
    }

    private fun open(endpoint: HostEndpoint, openQueue: Boolean = false) {
        if (clearingData) return
        retryQueue = null
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            showConnection()
            formMessage.text = "Update Android System WebView or Chrome, then try again. This app requires document-start script and web-message listener support for safe host-scoped recovery, folding, and system-bar colors."
            return
        }
        val savedPin = savedHosts.get(endpoint.origin)?.tlsFingerprint
        val suppliedPin = endpoint.tlsFingerprint
        if (openQueue && savedPin == null) return
        if (suppliedPin == null && savedPin != null && runCatching {
            HostPolicy.endpoint("${endpoint.origin}/?fp=$savedPin").tlsFingerprint != savedPin
        }.getOrDefault(true)) {
            showConnection()
            formMessage.text = "This saved desktop fingerprint is invalid. Paste a fresh Android pairing link from that desktop."
            formMessage.setTextColor(WARNING)
            return
        }
        if (suppliedPin != null && suppliedPin != savedPin) {
            confirmFingerprint(endpoint)
            return
        }
        val pin = suppliedPin ?: savedPin
        if (pin != null) {
            openPinned(HostEndpoint(endpoint.origin, endpoint.initialUrl, endpoint.token, pin),
                allowStoredSession = savedPin == pin, openQueue = openQueue)
        } else openUnpinned(endpoint)
    }

    private fun confirmFingerprint(endpoint: HostEndpoint) {
        if (!canShowDialog()) return
        val pin = endpoint.tlsFingerprint ?: return
        AlertDialog.Builder(this)
            .setTitle("Verify desktop fingerprint")
            .setMessage("Compare this full fingerprint with Settings > Remote access on ${endpoint.origin} before connecting.\n\n$pin")
            .setNegativeButton(R.string.dialog_cancel, null)
            .setPositiveButton("Trust this key") { _, _ ->
                if (!clearingData) openPinned(endpoint, allowStoredSession = false)
            }
            .show()
    }

    private fun openPinned(endpoint: HostEndpoint, allowStoredSession: Boolean, openQueue: Boolean = false) {
        invalidatePinnedAttempts()
        val pin = endpoint.tlsFingerprint ?: return
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) {
            showConnection()
            formMessage.text = "Update Android System WebView or Chrome to use Android certificate pairing. Binary web messages are required."
            formMessage.setTextColor(WARNING)
            return
        }
        val existing = hosts[endpoint.origin]
        // A notification always authenticates a fresh document, even if a retained view exists.
        if (!openQueue && allowStoredSession && existing != null && existing.tlsFingerprint == pin && !existing.failed &&
            !existing.needsReauthentication && endpoint.token == null) {
            show(existing)
            return
        }
        if (savedHosts.get(endpoint.origin) == null && savedHosts.all().size >= SavedHostRules.MAX_HOSTS) {
            showConnection()
            formMessage.text = getString(R.string.saved_hosts_full, endpoint.origin)
            formMessage.setTextColor(WARNING)
            return
        }
        formMessage.text = "Verifying the pinned desktop connection…"
        formMessage.setTextColor(FOREGROUND)
        progress.visibility = View.VISIBLE
        val host = HostView(endpoint.origin, endpoint.token, pin, PinnedHostTransport(endpoint.origin, pin), openQueue = openQueue)
        pinnedAttempts.put(endpoint.origin, host)?.let { if (!it.closed) retire(it) }
        startPinnedBootstrap(host, endpoint.token, allowStoredSession)
    }

    private fun openUnpinned(endpoint: HostEndpoint) {
        invalidatePinnedAttempts()
        val existing = hosts[endpoint.origin]
        if (existing != null && !existing.failed && endpoint.token == null) {
            show(existing)
            return
        }
        existing?.let { retire(it) }
        formMessage.setText(R.string.connection_intro_message)
        formMessage.setTextColor(FOREGROUND)
        val host = HostView(endpoint.origin, endpoint.token)
        hosts[endpoint.origin] = host
        host.view.visibility = View.GONE
        content.addView(host.view, 0, FrameLayout.LayoutParams(-1, -1))
        evictBeyondLimit(host)
        show(host)
        host.view.loadUrl(endpoint.initialUrl)
        progress.progress = 0
        progress.visibility = View.VISIBLE
    }

    private fun startPinnedBootstrap(host: HostView, token: String?, allowStoredSession: Boolean) {
        runPinnedAttempt(host) {
            val client = host.transport ?: return@runPinnedAttempt PinnedSignInResult.Failed.Network
            if (token != null) client.signIn(SignIn.Token(token)) else {
                val session = if (allowStoredSession) signIns.readPinnedSession(host.origin, host.tlsFingerprint!!) else null
                host.session = session
                client.bootstrap(session)
            }
        }
    }

    private fun startPinnedSignIn(host: HostView, signIn: SignIn) {
        if (host.closed) return
        host.session = null
        if (signIn is SignIn.Password) host.passwordAttempted = true
        progress.visibility = View.VISIBLE
        runPinnedAttempt(host) {
            host.transport?.signIn(signIn) ?: PinnedSignInResult.Failed.Network
        }
    }

    private fun runPinnedAttempt(host: HostView, attempt: () -> PinnedSignInResult) {
        try {
            pinnedWorker.execute {
                val result = try { attempt() } catch (error: Throwable) {
                    if (hasPinnedCertificateMismatch(error)) PinnedSignInResult.Failed.CertificateMismatch
                    else PinnedSignInResult.Failed.Network
                }
                runOnUiThread {
                    if (isDestroyed || clearingData || host.closed) return@runOnUiThread
                    if (pinnedAttempts[host.origin] !== host) {
                        retire(host)
                        return@runOnUiThread
                    }
                    handlePinnedResult(host, result)
                }
            }
        } catch (_: RejectedExecutionException) {
            if (!host.closed) retire(host)
        }
    }

    private fun handlePinnedResult(host: HostView, result: PinnedSignInResult) {
        if (BuildConfig.DEBUG) {
            val label = when (result) {
                is PinnedSignInResult.Accepted -> "Accepted"
                PinnedSignInResult.Rejected -> "Rejected"
                PinnedSignInResult.PasswordRequired -> "PasswordRequired"
                is PinnedSignInResult.Throttled -> "Throttled"
                is PinnedSignInResult.Failed.Status -> "Status(${result.code})"
                PinnedSignInResult.Failed.BundleMissing -> "BundleMissing"
                PinnedSignInResult.Failed.MarkerMissing -> "MarkerMissing"
                PinnedSignInResult.Failed.CertificateMismatch -> "CertificateMismatch"
                PinnedSignInResult.Failed.Network -> "Network"
            }
            Log.d("PinnedHost", "Pinned bootstrap result: $label")
        }
        if (host !== active) syncProgress()
        when (result) {
            is PinnedSignInResult.Accepted -> commitPinned(host, result.session, result.html)
            PinnedSignInResult.Rejected -> {
                val rejectedStoredSession = host.session != null
                if (rejectedStoredSession) {
                    stopAlerts(host.origin, host.tlsFingerprint)
                    signIns.deletePinnedSession(host.origin, host.tlsFingerprint!!)
                }
                host.session = null
                when {
                    host.pendingToken != null -> {
                        host.pendingToken = null
                        showFailure(host, SIGN_IN_NOT_ACCEPTED)
                    }
                    host.passwordAttempted -> promptPinnedPassword(host, getString(R.string.sign_in_wrong))
                    rejectedStoredSession && !host.discoveryAfterReject -> {
                        host.discoveryAfterReject = true
                        startPinnedBootstrap(host, null, allowStoredSession = false)
                    }
                    else -> showFailure(host, SIGN_IN_NOT_ACCEPTED)
                }
            }
            PinnedSignInResult.PasswordRequired -> {
                if (host.session != null) stopAlerts(host.origin, host.tlsFingerprint)
                promptPinnedPassword(host)
            }
            is PinnedSignInResult.Throttled -> {
                val seconds = result.retryAfterSeconds
                showFailure(host, "Too many sign-in attempts. ${if (seconds == null) "Retry later." else "Retry after $seconds seconds."} Saved sign-in data was kept.")
            }
            PinnedSignInResult.Failed.CertificateMismatch ->
                pinnedTransportFailed(host, PinnedCertificateMismatchException("The desktop key changed."))
            PinnedSignInResult.Failed.MarkerMissing ->
                showFailure(host, "Update omp-ui on this desktop to use Android certificate pairing")
            PinnedSignInResult.Failed.BundleMissing ->
                showFailure(host, "The desktop's hosted web bundle is missing. Build it on the desktop, then retry Android pairing.")
            PinnedSignInResult.Failed.Network ->
                showFailure(host, "Could not reach the pinned desktop. Check the address and network, then retry.")
            is PinnedSignInResult.Failed.Status ->
                showFailure(host, "The pinned desktop returned HTTP ${result.code}. Check remote access and sign-in, then retry.")
        }
    }

    private fun commitPinned(host: HostView, session: PinnedSession, html: String) {
        if (host.closed || pinnedAttempts[host.origin] !== host) return
        val origin = host.origin
        val pin = host.tlsFingerprint ?: return
        val previousRecord = savedHosts.get(origin)
        val previousPin = previousRecord?.tlsFingerprint
        val previousSession = if (previousPin == pin) signIns.readPinnedSession(origin, pin) else null
        if (!signIns.writePinnedSession(origin, pin, session)) {
            if (previousSession == null) signIns.deletePinnedSession(origin, pin)
            else signIns.writePinnedSession(origin, pin, previousSession)
            showFailure(host, "Android could not save the pinned sign-in securely. The previous host connection was kept.")
            return
        }
        if (!savedHosts.commitPin(origin, pin)) {
            if (previousSession == null) signIns.deletePinnedSession(origin, pin)
            else signIns.writePinnedSession(origin, pin, previousSession)
            showFailure(host, "Android could not save this host. The previous host connection and record were kept.")
            return
        }
        pinnedAttempts.remove(origin)
        host.session = session
        host.bootstrapHtml = html
        host.pendingToken = null
        hosts[origin]?.let { if (it !== host) retire(it) }
        if (previousPin != null && previousPin != pin) {
            previousRecord?.let(AlertHost::from)?.let(::stopAlerts)
            signIns.deletePinnedSession(origin, previousPin)
        }
        if (previousPin == null) signIns.delete(origin)
        hosts[origin] = host
        host.view.visibility = View.GONE
        content.addView(host.view, 0, FrameLayout.LayoutParams(-1, -1))
        evictBeyondLimit(host)
        show(host)
        host.view.loadUrl(host.viewOrigin + if (host.openQueue) HostPolicy.AGENT_QUEUE else "/")
        progress.progress = 0
        progress.visibility = View.VISIBLE
        refreshHostLists()
    }

    private fun reauthenticatePinned(host: HostView, confirmed: Boolean) {
        if (host.closed || host.tlsFingerprint == null) return
        val origin = host.origin
        val pin = host.tlsFingerprint
        stopAlerts(origin, pin)
        if (confirmed && host.session != null) {
            signIns.deletePinnedSession(origin, pin)
            host.session = null
        }
        if (pinnedAttempts.isNotEmpty()) {
            // The newer candidate owns the foreground, but the revoked host must stop immediately.
            // Keep only its retained view for possible display after the candidate resolves.
            host.socketBridge?.revoke()
            host.socketBridge = null
            host.transport?.close()
            host.transport = null
            host.needsReauthentication = true
            return
        }
        val wasActive = host === active
        retire(host)
        if (wasActive) {
            showConnection()
            openPinned(HostEndpoint(origin, "$origin/", null, pin), allowStoredSession = false, openQueue = host.openQueue)
        }
    }

    private fun pinnedTransportFailed(host: HostView, error: Throwable) {
        if (host.closed) return
        if (hasPinnedCertificateMismatch(error)) {
            stopAlerts(host.origin, host.tlsFingerprint)
            host.transport?.close()
            host.transport = null
            showFailure(host, "Desktop fingerprint changed. Copy a fresh Android pairing link from that desktop.")
        } else if (host === active) {
            showFailure(host, "Could not reach the pinned desktop. Check the address and network, then retry.")
        } else retire(host)
    }

    private fun promptPinnedPassword(host: HostView, message: String? = null) {
        if (!canShowDialog() || host.closed) return
        val password = passwordField()
        val builder = AlertDialog.Builder(this)
            .setTitle(getString(R.string.sign_in_title, hostLabel(host.origin)))
            .setView(dialogBody(password))
            .setNegativeButton(R.string.dialog_cancel) { _, _ ->
                if (!host.closed) retire(host)
                syncProgress()
            }
            .setPositiveButton(R.string.sign_in_confirm, null)
        if (message != null) builder.setMessage(message)
        builder.setOnCancelListener { if (!host.closed) retire(host); syncProgress() }
        val dialog = builder.create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val secret = password.text.toString()
                if (secret.isEmpty()) {
                    password.error = "Enter the desktop password."
                    return@setOnClickListener
                }
                dialog.dismiss()
                if (!clearingData && !host.closed) startPinnedSignIn(host, SignIn.Password(secret))
            }
        }
        dialog.show()
    }

    /** Makes a live view current; only the current view carries R.id.remote_webview. */
    private fun show(host: HostView) {
        val previous = active
        if (previous != null && previous !== host) {
            pendingFiles?.onReceiveValue(null)
            pendingFiles = null
            fileOrigin = null
            if (::downloads.isInitialized) downloads.cancel()
            previous.view.id = View.NO_ID
            previous.view.visibility = View.GONE
        }
        host.view.id = R.id.remote_webview
        active = host
        host.shownAtMs = SystemClock.uptimeMillis()
        // Touch first: a missing list is seeded before "origin" names this not-yet-loaded host.
        savedHosts.touch(host.origin)
        preferences.edit { putString("origin", host.origin) }
        syncProgress()
        hideIme()
        connection.visibility = View.GONE
        switcher.visibility = View.GONE
        host.view.visibility = View.VISIBLE
        host.view.requestFocus()
        publishViewport()
        refreshSystemBars()
    }

    private fun evictBeyondLimit(keep: HostView) {
        while (hosts.size > MAX_LIVE_HOSTS) {
            val victim = hosts.values.filter { it !== keep && it !== active }.minByOrNull { it.shownAtMs } ?: return
            retire(victim)
            notice(getString(R.string.host_evicted, hostLabel(victim.origin)))
        }
    }

    private fun retire(host: HostView, rendererGone: Boolean = false) {
        if (host.closed) return
        host.closed = true
        if (hosts[host.origin] === host) hosts.remove(host.origin)
        if (pinnedAttempts[host.origin] === host) pinnedAttempts.remove(host.origin)
        if (active === host) {
            pendingFiles?.onReceiveValue(null)
            pendingFiles = null
            fileOrigin = null
            if (::downloads.isInitialized) downloads.cancel(clearPage = !rendererGone)
            active = null
        }
        val view = host.view
        view.id = View.NO_ID
        content.removeView(view)
        host.socketBridge?.close(removeListener = !rendererGone)
        host.socketBridge = null
        host.transport?.close()
        host.transport = null
        if (!rendererGone) {
            WebViewCompat.removeWebMessageListener(view, "__ompAndroidChrome")
            view.stopLoading()
        }
        view.removeAllViews()
        view.destroy()
        refreshSystemBars()
        refreshHostLists()
    }

    private fun invalidatePinnedAttempts() {
        pinnedAttempts.values.toList().forEach { retire(it) }
    }

    private fun closeAllHosts() {
        (hosts.values.toList() + pinnedAttempts.values.toList() + listOfNotNull(active)).distinct().forEach { retire(it) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(host: HostView): WebView = WebView(this).apply {
        val origin = host.viewOrigin
        isSaveEnabled = false
        setBackgroundColor(BACKGROUND)
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            mediaPlaybackRequiresUserGesture = true
            setGeolocationEnabled(false)
            safeBrowsingEnabled = true
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(this, false)
        WebViewCompat.addWebMessageListener(this, "__ompAndroidChrome", setOf(origin)) { view, message, sourceOrigin, isMainFrame, _ ->
            if (!isMainFrame || view !== host.view || host.closed || host.failed || clearingData ||
                !HostPolicy.isTrusted(sourceOrigin.toString(), origin) || !HostPolicy.isTrusted(view.url, origin) ||
                message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
            val value = message.data ?: return@addWebMessageListener
            if (value.length != 7 || !CHROME_COLOR.matches(value)) return@addWebMessageListener
            val color = Color.parseColor(value)
            if (color == host.background) return@addWebMessageListener
            host.background = color
            view.setBackgroundColor(color)
            if (host === active) refreshSystemBars()
        }
        WebViewCompat.addDocumentStartJavaScript(this, ShellScripts.documentStart(origin), setOf(origin))
        webViewClient = HostWebViewClient(host)
        webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView, value: Int) {
                if (host !== active || host.closed) return
                this@MainActivity.progress.progress = value
                this@MainActivity.progress.visibility = if (value == 100 || host.failed) View.GONE else View.VISIBLE
            }
            override fun onPermissionRequest(request: PermissionRequest) { request.deny() }
            override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
                callback.invoke(origin, false, false)
            }
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                if (view !== webView || !HostPolicy.isTrusted(view.url, trustedOrigin)) return false
                pendingFiles?.onReceiveValue(null)
                pendingFiles = callback
                fileOrigin = trustedOrigin
                val types = params.acceptTypes.filter { it.contains('/') && !it.contains(';') }
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = types.singleOrNull() ?: "*/*"
                    if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                try { filePicker.launch(intent) } catch (_: ActivityNotFoundException) {
                    pendingFiles = null
                    fileOrigin = null
                    callback.onReceiveValue(null)
                    notice("No document picker is installed on this device.")
                }
                return true
            }
        }
        setDownloadListener { url, _, disposition, mime, _ -> if (host === active) downloads.request(url, disposition, mime) }
        addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> if (host === active) publishViewport() }
    }

    private inner class HostWebViewClient(private val host: HostView) : WebViewClient() {
        private var leavingLogin = false

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            if (host.closed || clearingData) return true
            if (url == "omp-ui://host-connection") {
                if (host === active && request.isForMainFrame && request.hasGesture() && request.method == "GET" &&
                    HostPolicy.isTrusted(view.url, host.viewOrigin)) showSwitcher()
                return true
            }
            if (host.tlsFingerprint != null && HostPolicy.isTrusted(url, host.origin)) return true
            if (HostPolicy.isTrusted(url, host.viewOrigin)) {
                if (host.tlsFingerprint != null && request.isForMainFrame && Uri.parse(url).path == "/login") {
                    reauthenticatePinned(host, confirmed = false)
                    return true
                }
                return false
            }
            if (host === active && HostPolicy.opensExternally(url, request.isForMainFrame, request.hasGesture(), request.method)) openExternal(url)
            return true
        }

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (host.closed || clearingData) return blocked()
            if (host.tlsFingerprint != null) {
                val url = request.url.toString()
                if (HostPolicy.isTrusted(url, host.origin)) return blocked()
                if (!HostPolicy.isTrusted(url, host.viewOrigin) || request.method != "GET") return blocked()
                return interceptPinned(host, request)
            }
            // WebView only exposes the initial resource URL here, not redirect destinations.
            // This blocks direct foreign POSTs; it is not an egress firewall. The trusted
            // host must not redirect POSTs to other origins. HTTPS subresources stay browser-owned.
            // A hidden live host keeps its own sockets and fetches under its own origin policy.
            if (HostPolicy.allowsRequest(request.url.toString(), host.origin, request.isForMainFrame)) return null
            return blocked()
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            if (host.closed) return
            if (HostPolicy.isTrusted(url, host.viewOrigin)) {
                host.socketBridge?.resetDocument()
                host.loadError = false
            } else {
                view.stopLoading()
                showFailure(host, "Navigation outside the connected host was blocked. Choose another host below.")
            }
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (host.closed || !HostPolicy.isTrusted(url, host.viewOrigin)) return
            val loginPage = Uri.parse(url).path == "/login"
            if (host.tlsFingerprint != null && loginPage) {
                reauthenticatePinned(host, confirmed = false)
                return
            }
            // Credential forms are not app navigation: Back must not revisit a POST
            // or replace the live renderer with an ERR_CACHE_MISS error page.
            if (loginPage || leavingLogin) view.clearHistory()
            leavingLogin = loginPage
            CookieManager.getInstance().flush()
            // Pairing tokens must not remain in WebView's visible navigation entry.
            view.evaluateJavascript("""
                (() => {
                  if (location.origin !== ${org.json.JSONObject.quote(host.viewOrigin)}) return;
                  const u = new URL(location.href);
                  if (u.searchParams.has('t')) { u.searchParams.delete('t'); history.replaceState(history.state, '', u); }
                })();
            """.trimIndent(), null)
            if (host === active) publishViewport()
            if (host.tlsFingerprint == null) onHostPageLoaded(host, url) else host.everLoaded = true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (host.closed || !request.isForMainFrame) return
            host.loadError = true
            if (!host.failed) showFailure(host, "Could not reach the host. Check that remote access is enabled, the address and port are correct, and this device can reach the LAN or NetBird network. If the desktop uses self-signed HTTPS, scan its QR code or paste its Android pairing link from Settings > Remote access.")
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (host.closed || !request.isForMainFrame) return
            val url = request.url.toString()
            if (HostPolicy.isLoginErrorPage(url, host.viewOrigin, request.method, response.statusCode, response.mimeType)) return
            if (response.statusCode < 400) return
            host.loadError = true
            if (response.statusCode == 401 || response.statusCode == 403) {
                if (host.tlsFingerprint != null) {
                    if (response.statusCode == 401) reauthenticatePinned(host, confirmed = true)
                    else showFailure(host, SIGN_IN_NOT_ACCEPTED)
                    return
                }
                if (HostPolicy.isTrusted(url, host.viewOrigin) && trySavedSignIn(host, Reason.UNAUTHORIZED)) return
                showFailure(host, SIGN_IN_NOT_ACCEPTED)
            } else {
                showFailure(host, "The host returned HTTP ${response.statusCode}. Check the host and its remote web bundle, then retry.")
            }
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
            if (host.closed) return
            val message = if (host.tlsFingerprint != null)
                "Desktop fingerprint changed. Copy a fresh Android pairing link from that desktop."
            else if (host.origin.startsWith("https:"))
                "The HTTPS certificate could not be verified by Android. For a self-signed desktop, scan its QR code or paste its Android pairing link from Settings > Remote access. Certificate errors are never bypassed."
            else "The HTTPS certificate could not be verified. Fix the host's certificate. Certificate errors are never bypassed."
            showFailure(host, message)
        }

        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, hostName: String, realm: String) {
            handler.cancel()
            if (!host.closed) showFailure(host, "HTTP Basic authentication is not supported. Use omp-ui's own sign-in page or pairing link.")
        }

        // One renderer serves every WebView in this app, so this fires once per live view.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (host.closed) return true
            val wasActive = host === active
            retire(host, rendererGone = true)
            if (wasActive) {
                notice(getString(R.string.renderer_restarted))
                runCatching { HostPolicy.endpoint(host.origin) }.onSuccess { open(it, host.openQueue) }
            }
            return true
        }
    }

    private fun blocked(): WebResourceResponse =
        WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))

    private fun interceptPinned(host: HostView, request: WebResourceRequest): WebResourceResponse {
        val uri = request.url
        val path = uri.encodedPath ?: return blocked()
        if (uri.encodedFragment != null) return blocked()
        val target = HostPolicy.pinnedViewTarget(path, uri.encodedQuery, request.isForMainFrame) ?: return blocked()
        if (path == "/") {
            val html = host.bootstrapHtml
            if (html != null) {
                host.bootstrapHtml = null
                return WebResourceResponse("text/html", "UTF-8", 200, "OK",
                    pinnedHeaders(), ByteArrayInputStream(html.toByteArray(Charsets.UTF_8)))
            }
        }
        val client = host.transport ?: return localPinnedFailure()
        val credential = pinnedCredential(host)
        if (credential == null) {
            runOnUiThread { reauthenticatePinned(host, confirmed = false) }
            return localPinnedFailure()
        }
        return try {
            val response = client.get(target, credential)
            val status = response.code
            if (status in 300..399) {
                response.close()
                return localPinnedFailure()
            }
            if (status == 401 && path == "/healthz") {
                runOnUiThread { reauthenticatePinned(host, confirmed = true) }
            }
            val contentType = response.header("Content-Type")?.substringBefore(';')?.trim()
                ?.takeIf { MIME.matches(it) } ?: mimeFor(path)
            val encoding = if (contentType.startsWith("text/") || contentType in setOf("application/javascript", "application/json", "application/manifest+json")) "UTF-8" else null
            if (path == "/manifest.webmanifest" && status == 200) {
                val body = response.body
                val text = body?.let { readBoundedPinnedText(it, 64 * 1024) }
                response.close()
                val manifest = text?.let { value ->
                    runCatching {
                        org.json.JSONObject(value).put("start_url", "./").put("scope", "./").toString()
                    }.getOrNull()
                } ?: return localPinnedFailure()
                return WebResourceResponse(contentType, encoding, status, reasonFor(status), pinnedHeaders(),
                    ByteArrayInputStream(manifest.toByteArray(Charsets.UTF_8)))
            }
            val body = response.body
            if (body == null) {
                response.close()
                return WebResourceResponse(contentType, encoding, status, reasonFor(status), pinnedHeaders(),
                    ByteArrayInputStream(ByteArray(0)))
            }
            try {
                WebResourceResponse(contentType, encoding, status, reasonFor(status),
                    pinnedHeaders(response.header("Content-Disposition")), body.byteStream())
            } catch (error: Throwable) {
                response.close()
                throw error
            }
        } catch (error: Throwable) {
            if (BuildConfig.DEBUG) Log.w("PinnedHost", "Pinned request failed for $path", error)
            if (hasPinnedCertificateMismatch(error)) runOnUiThread { pinnedTransportFailed(host, error) }
            localPinnedFailure()
        }
    }

    private fun pinnedHeaders(disposition: String? = null): Map<String, String> {
        val headers = mutableMapOf(
            "Cache-Control" to "no-store",
            "Content-Security-Policy" to "connect-src 'self' blob:; worker-src 'none'",
        )
        if (disposition != null && disposition.length <= 1024 && disposition.none { it.isISOControl() }) {
            headers["Content-Disposition"] = disposition
        }
        return headers
    }

    private fun readBoundedPinnedText(body: okhttp3.ResponseBody, maximum: Int): String? {
        if (body.contentLength() > maximum) return null
        return body.byteStream().use { input ->
            val output = java.io.ByteArrayOutputStream()
            val buffer = ByteArray(8192)
            while (true) {
                val count = input.read(buffer)
                if (count == -1) break
                if (output.size() + count > maximum) return null
                output.write(buffer, 0, count)
            }
            output.toString(Charsets.UTF_8.name())
        }
    }

    private fun localPinnedFailure(): WebResourceResponse =
        WebResourceResponse("text/plain", "UTF-8", 502, "Pinned host request failed",
            pinnedHeaders(), ByteArrayInputStream(ByteArray(0)))

    private fun mimeFor(path: String): String = when {
        path == "/" -> "text/html"
        path == "/healthz" -> "text/plain"
        path == "/manifest.webmanifest" -> "application/manifest+json"
        path == "/icon.png" -> "image/png"
        path.endsWith(".js") -> "application/javascript"
        path.endsWith(".css") -> "text/css"
        path.endsWith(".svg") -> "image/svg+xml"
        path.endsWith(".png") -> "image/png"
        path.endsWith(".woff2") -> "font/woff2"
        else -> "application/octet-stream"
    }

    private fun reasonFor(status: Int): String = when (status) {
        200 -> "OK"
        401 -> "Unauthorized"
        403 -> "Forbidden"
        404 -> "Not Found"
        429 -> "Too Many Requests"
        503 -> "Service Unavailable"
        else -> "Host response"
    }

    private fun pinnedCredential(host: HostView): String? {
        val session = host.session ?: return null
        return session.cookieValue.takeIf { session.expiresAtMs > System.currentTimeMillis() }
    }

    private fun pinnedViewOrigin(origin: String, fingerprint: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$origin\n$fingerprint".toByteArray(Charsets.UTF_8))
        val suffix = digest.take(24).joinToString("") { "%02x".format(it) }
        return "https://omp-$suffix.invalid"
    }

    private fun hasPinnedCertificateMismatch(error: Throwable): Boolean {
        var current: Throwable? = error
        while (current != null) {
            if (current is PinnedCertificateMismatchException) return true
            current = current.cause
        }
        return false
    }

    private fun publishViewport() {
        val view = webView ?: return
        val origin = trustedOrigin ?: return
        if (!HostPolicy.isTrusted(view.url, origin) || view.width == 0) return
        val location = IntArray(2)
        view.getLocationInWindow(location)
        val edge = fold?.let {
            FoldGeometry.relativeRightEdge(it.isSeparating, it.orientation == FoldingFeature.Orientation.VERTICAL,
                it.state == FoldingFeature.State.FLAT, it.bounds.left, it.bounds.right, location[0], view.width)
        }
        view.evaluateJavascript(ShellScripts.viewport(origin, edge, view.width), null)
    }

    private fun handleBack() {
        if (clearingData) return
        if (::qrScanner.isInitialized && qrScanner.isOpen) {
            qrScanner.close()
            return
        }
        if (switcher.isVisible) {
            hideSwitcher()
            return
        }
        if (connection.isVisible) {
            if (active?.failed == false) hideConnection() else finish()
            return
        }
        val view = webView
        val origin = trustedOrigin
        if (view == null || origin == null || !HostPolicy.isTrusted(view.url, origin)) {
            showConnection()
            return
        }
        view.evaluateJavascript(ShellScripts.back(origin)) { handled ->
            if (view !== webView || connection.isVisible || switcher.isVisible ||
                handled == "true") return@evaluateJavascript
            val history = view.copyBackForwardList()
            val previous = history.currentIndex - 1
            if (previous >= 0 && HostPolicy.isTrusted(history.getItemAtIndex(previous).url, origin)) view.goBack()
            else showConnection()
        }
    }

    private fun showConnection() {
        if (clearingData) return
        switcher.visibility = View.GONE
        connection.visibility = View.VISIBLE
        webView?.visibility = View.INVISIBLE
        resume.visibility = if (active?.failed == false) View.VISIBLE else View.GONE
        refreshHostLists()
        refreshSystemBars()
    }

    private fun hideConnection() {
        if (clearingData) return
        invalidatePinnedAttempts()
        syncProgress()
        val stale = active?.takeIf { it.needsReauthentication }
        if (stale != null) {
            val origin = stale.origin
            val pin = stale.tlsFingerprint ?: return
            retire(stale)
            openPinned(HostEndpoint(origin, "$origin/", null, pin), allowStoredSession = false, openQueue = stale.openQueue)
            return
        }
        val view = webView ?: return
        hideIme()
        connection.visibility = View.GONE
        view.visibility = View.VISIBLE
        view.requestFocus()
        publishViewport()
        refreshSystemBars()
    }

    private fun showSwitcher() {
        if (clearingData) return
        hideIme()
        switcher.visibility = View.VISIBLE
        refreshHostLists()
        refreshSystemBars()
    }

    private fun hideSwitcher() {
        if (switcher.visibility != View.VISIBLE) return
        switcher.visibility = View.GONE
        if (connection.visibility != View.VISIBLE) webView?.requestFocus()
        refreshSystemBars()
    }

    private fun hideIme() {
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(address.windowToken, 0)
        address.clearFocus()
    }

    private fun showFailure(host: HostView, message: String) {
        if (host.closed || clearingData) return
        val candidate = hosts[host.origin] !== host
        if (host !== active && !candidate) {
            // A hidden live view fails silently; it reloads cold when picked again.
            retire(host)
            return
        }
        host.failed = true
        progress.visibility = View.GONE
        if (!host.everLoaded) {
            // A failed connection never costs the view the user came from.
            val fallback = hosts.values.filter { it !== host && !it.failed && !it.needsReauthentication }
                .maxByOrNull { it.shownAtMs }
            retire(host)
            fallback?.let { show(it) }
        }
        showConnection()
        retryQueue = if (host.openQueue) savedHosts.get(host.origin)?.let(AlertHost::from)
            ?.takeIf { it.pin == host.tlsFingerprint } else null
        address.setText(host.origin)
        formMessage.text = "$message\n\nTap Connect to retry. Your host sessions are unchanged."
        formMessage.setTextColor(WARNING)
    }

    /** Re-renders whichever saved-host lists are showing. Never reads saved hosts while local data is cleared. */
    private fun refreshHostLists() {
        if (clearingData || isDestroyed) return
        val panel = connection.isVisible
        val sheet = switcher.isVisible
        if (!panel && !sheet) return
        val saved = savedHosts.all()
        val current = active?.takeIf { !it.failed }?.origin
        val live = hosts.values.filter { !it.failed }.map { it.origin }.toSet()
        if (panel) {
            HostRows.render(savedList, saved, current, live, ::pickHost, ::showHostMenu)
            savedList.visibility = if (saved.isEmpty()) View.GONE else View.VISIBLE
            savedHeading.visibility = savedList.visibility
        }
        if (sheet) HostRows.render(switcherList, saved, current, live, ::pickHost, ::showHostMenu)
    }

    private fun pickHost(saved: SavedHost) {
        if (clearingData) return
        val current = active
        if (current != null && current.origin == saved.origin && !current.failed && !current.needsReauthentication) {
            invalidatePinnedAttempts()
            hideSwitcher()
            hideConnection()
            return
        }
        runCatching { HostPolicy.endpoint(saved.origin) }.onSuccess { open(it) }
    }

    private fun showHostMenu(saved: SavedHost) {
        if (!canShowDialog()) return
        val origin = saved.origin
        val pin = saved.tlsFingerprint
        val hasSignIn = if (pin == null) signIns.has(origin)
        else runCatching { signIns.readPinnedSession(origin, pin) != null }.getOrDefault(false)
        val actions = mutableListOf<Pair<String, () -> Unit>>(
            getString(R.string.host_menu_rename) to { promptRename(origin) },
        )
        if (pin == null) {
            actions += getString(if (hasSignIn) R.string.host_menu_replace_password else R.string.host_menu_save_password) to {
                promptSignIn(origin, null)
            }
        }
        AlertHost.from(saved)?.let { host ->
            if (alerts.enabled(host)) {
                if (!alerts.canPost()) actions += getString(R.string.agent_alert_blocked) to ::explainBlockedAlerts
                actions += getString(R.string.agent_alert_disable) to {
                    stopAlerts(host)
                    notice(getString(R.string.agent_alert_disabled))
                }
            } else {
                actions += getString(R.string.agent_alert_enable) to { requestAlerts(host) }
            }
        }
        if (hasSignIn) actions += getString(R.string.host_menu_forget_sign_in) to {
            if (pin == null) signIns.delete(origin) else {
                stopAlerts(origin, pin)
                pinnedAttempts[origin]?.let { retire(it) }
                signIns.deletePinnedSession(origin, pin)
                hosts[origin]?.let { retire(it) }
                refreshHostLists()
            }
        }
        actions += getString(R.string.host_menu_remove) to { confirmRemove(origin) }
        AlertDialog.Builder(this)
            .setTitle(saved.name)
            .setItems(actions.map { it.first }.toTypedArray()) { _, which -> if (!clearingData) actions[which].second() }
            .show()
    }

    private fun stopAlerts(origin: String, pin: String?) {
        val host = savedHosts.get(origin)?.let(AlertHost::from) ?: return
        if (host.pin == pin) stopAlerts(host)
    }

    private fun stopAlerts(host: AlertHost) {
        if (permissionHost?.key == host.key) permissionHost = null
        if (retryQueue?.key == host.key) retryQueue = null
        alerts.disable(host)
    }

    private fun requestAlerts(host: AlertHost) {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED) {
            if (beginAlertPermission(host)) notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else continueAlertOptIn(host, granted = true)
    }

    internal fun beginAlertPermission(host: AlertHost): Boolean {
        if (permissionHost != null || !canShowDialog() || !alerts.canEnable(host)) return false
        permissionHost = host
        return true
    }

    internal fun onAlertPermissionResult(granted: Boolean) {
        val host = permissionHost ?: return
        permissionHost = null
        continueAlertOptIn(host, granted)
    }

    private fun continueAlertOptIn(host: AlertHost, granted: Boolean) {
        // The saved pin can change even after recreation, before either a grant or a denial arrives.
        if (!canShowDialog() || !alerts.canEnable(host)) return
        if (granted && alerts.canPost()) promptAlertCode(host) else explainBlockedAlerts()
    }

    private fun explainBlockedAlerts() {
        if (!canShowDialog()) return
        AlertDialog.Builder(this)
            .setTitle(R.string.agent_alert_title)
            .setMessage(R.string.agent_alert_denied)
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun promptAlertCode(host: AlertHost) {
        val code = passwordField().apply {
            id = R.id.agent_alert_code
            setHint(R.string.agent_alert_code)
            setSingleLine(true)
            imeOptions = android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        }
        val body = dialogBody(dialogText(getString(R.string.agent_alert_pair, host.origin)), code,
            dialogText(getString(R.string.agent_alert_limits)))
        val dialog = AlertDialog.Builder(this)
            .setTitle(R.string.agent_alert_title)
            .setView(ScrollView(this).apply { addView(body) })
            .setNegativeButton(R.string.dialog_cancel, null)
            .setPositiveButton(R.string.agent_alert_enable_confirm, null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val value = code.text.toString().trim()
                if (!AgentAlertProtocol.pairingCode.matches(value)) {
                    code.error = getString(R.string.agent_alert_invalid_code)
                    return@setOnClickListener
                }
                dialog.dismiss()
                alerts.pair(host, value) { success ->
                    runOnUiThread {
                        if (!canShowDialog()) return@runOnUiThread
                        notice(if (success && alerts.enabled(host)) getString(R.string.agent_alert_enabled, hostLabel(host.origin))
                            else getString(R.string.agent_alert_error))
                    }
                }
            }
        }
        dialog.show()
    }

    private fun promptRename(origin: String) {
        if (!canShowDialog()) return
        val current = savedHosts.get(origin) ?: return
        val name = nameField(current.name)
        AlertDialog.Builder(this)
            .setTitle(R.string.rename_title)
            .setView(dialogBody(dialogText(getString(R.string.save_host_name_label)), name))
            .setNegativeButton(R.string.dialog_cancel, null)
            .setPositiveButton(R.string.save_host_save) { _, _ ->
                if (clearingData) return@setPositiveButton
                savedHosts.rename(origin, SavedHostRules.cleanName(name.text.toString(), origin))
                refreshHostLists()
            }
            .show()
    }

    private fun confirmRemove(origin: String) {
        if (!canShowDialog()) return
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.remove_title, hostLabel(origin)))
            .setMessage(R.string.remove_message)
            .setNegativeButton(R.string.dialog_cancel, null)
            .setPositiveButton(R.string.remove_confirm) { _, _ ->
                if (clearingData) return@setPositiveButton
                val pin = savedHosts.get(origin)?.tlsFingerprint
                stopAlerts(origin, pin)
                pinnedAttempts[origin]?.let { retire(it) }
                savedHosts.remove(origin)
                signIns.delete(origin)
                if (pin != null) signIns.deletePinnedSession(origin, pin)
                // Ordinary visible views stay connected; pinned views own native credentials and retire.
                hosts[origin]?.takeIf { pin != null || it !== active }?.let { retire(it) }
                refreshHostLists()
            }
            .show()
    }

    private fun onHostPageLoaded(host: HostView, url: String?) {
        if (host.closed || host.failed || host.loadError || clearingData) return
        host.everLoaded = true
        val origin = host.origin
        val login = url?.let { it.toUri().path } == "/login"
        if (!host.savePrompted && savedHosts.get(origin) == null) {
            host.savePrompted = true
            // The record exists before any dialog: dismissing it keeps the default name.
            if (!savedHosts.add(origin)) notice(getString(R.string.saved_hosts_full, origin))
            else {
                refreshHostLists()
                if (host === active) promptSaveHost(host, login)
            }
        }
        val saved = savedHosts.get(origin) != null
        val token = host.pendingToken
        host.pendingToken = null
        // A login page means the host rejected the pairing token; keep only an accepted one.
        if (!login && token != null && saved) runCatching { signIns.write(origin, SignIn.Token(token)) }
        if (login && saved) trySavedSignIn(host, Reason.LOGIN_PAGE)
    }

    private fun promptSaveHost(host: HostView, login: Boolean) {
        if (!canShowDialog()) return
        val origin = host.origin
        val name = nameField(SavedHostRules.defaultName(origin))
        val password = if (login) passwordField() else null
        val fields = mutableListOf<View>(dialogText(getString(R.string.save_host_name_label)), name)
        if (password != null) {
            fields += dialogText(getString(R.string.save_host_password_label)).apply { setPadding(0, dp(12), 0, 0) }
            fields += password
            fields += dialogText(getString(R.string.save_host_password_note)).apply { textSize = 13f }
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.save_host_title)
            .setView(dialogBody(*fields.toTypedArray()))
            .setPositiveButton(R.string.save_host_save) { _, _ ->
                if (clearingData) return@setPositiveButton
                savedHosts.rename(origin, SavedHostRules.cleanName(name.text.toString(), origin))
                refreshHostLists()
                val secret = password?.text?.toString().orEmpty()
                if (secret.isNotEmpty()) verifyAndSave(origin, SignIn.Password(secret))
            }
            .setNegativeButton(getString(R.string.save_host_default), null)
            .setCancelable(true)
            .show()
    }

    private fun promptSignIn(origin: String, message: String?) {
        if (!canShowDialog()) return
        val password = passwordField()
        val builder = AlertDialog.Builder(this)
            .setTitle(getString(R.string.sign_in_title, hostLabel(origin)))
            .setView(dialogBody(password))
            .setNegativeButton(R.string.dialog_cancel, null)
            .setPositiveButton(R.string.sign_in_confirm) { _, _ ->
                val secret = password.text.toString()
                if (secret.isNotEmpty() && !clearingData) verifyAndSave(origin, SignIn.Password(secret))
            }
        if (message != null) builder.setMessage(message)
        builder.show()
    }

    /** Verifies natively before anything is saved; nothing is kept for a throttled or unreachable host. */
    private fun verifyAndSave(origin: String, signIn: SignIn) {
        if (clearingData) return
        if (trustedOrigin == origin) progress.visibility = View.VISIBLE
        val started = verify(origin, signIn) { result ->
            if (savedHosts.get(origin)?.tlsFingerprint != null) return@verify
            if (trustedOrigin == origin) syncProgress()
            when (result) {
                is SignInResult.Accepted -> {
                    if (savedHosts.get(origin) != null) runCatching { signIns.write(origin, signIn) }
                    applyCookies(origin, result.cookies)
                    hosts[origin]?.takeIf { !it.closed && it.view.url?.let { url -> url.toUri().path } == "/login" }
                        ?.view?.loadUrl("$origin/")
                }
                SignInResult.Rejected -> promptSignIn(origin, getString(R.string.sign_in_wrong))
                is SignInResult.Throttled -> notice(getString(R.string.sign_in_throttled, hostLabel(origin)))
                is SignInResult.Failed -> notice(getString(R.string.sign_in_unreachable, hostLabel(origin)))
            }
        }
        if (!started && trustedOrigin == origin) syncProgress()
    }

    /** Uses a saved sign-in at most once per view, when the host shows its login page or answers 401/403. */
    private fun trySavedSignIn(host: HostView, reason: Reason): Boolean {
        if (host.autoSignInTried || clearingData || host.closed) return false
        val signIn = signIns.read(host.origin) ?: return false
        host.autoSignInTried = true
        if (host === active) progress.visibility = View.VISIBLE
        val started = verify(host.origin, signIn) { result ->
            if (host.closed) return@verify
            if (host === active) syncProgress()
            val origin = host.origin
            when (result) {
                is SignInResult.Accepted -> {
                    applyCookies(origin, result.cookies)
                    host.view.loadUrl("$origin/")
                }
                SignInResult.Rejected -> {
                    signIns.delete(origin)
                    if (signIn is SignIn.Password) {
                        if (host === active) promptSignIn(origin, getString(R.string.sign_in_saved_rejected, hostLabel(origin)))
                    } else notice(getString(R.string.sign_in_token_rejected, hostLabel(origin)))
                    if (reason == Reason.UNAUTHORIZED) showFailure(host, SIGN_IN_NOT_ACCEPTED)
                }
                is SignInResult.Throttled -> {
                    notice(getString(R.string.sign_in_throttled, hostLabel(origin)))
                    if (reason == Reason.UNAUTHORIZED) showFailure(host, SIGN_IN_NOT_ACCEPTED)
                }
                is SignInResult.Failed -> {
                    notice(getString(R.string.sign_in_unreachable, hostLabel(origin)))
                    if (reason == Reason.UNAUTHORIZED) showFailure(host, SIGN_IN_NOT_ACCEPTED)
                }
            }
        }
        if (!started && host === active) syncProgress()
        return started
    }

    /** Runs one blocking verification off the main thread; results are dropped once this Activity is gone. */
    private fun verify(origin: String, signIn: SignIn, done: (SignInResult) -> Unit): Boolean = try {
        signInWorker.execute {
            val result = try { HostSignIn.verify(origin, signIn) } catch (_: Exception) { SignInResult.Failed(null) }
            runOnUiThread { if (!isDestroyed && !clearingData) done(result) }
        }
        true
    } catch (_: RejectedExecutionException) { false }

    private fun applyCookies(origin: String, cookies: List<String>) {
        val manager = CookieManager.getInstance()
        cookies.forEach { manager.setCookie(origin, it) }
        manager.flush()
    }

    private fun syncProgress() {
        val host = active
        val value = host?.view?.progress ?: 100
        progress.progress = value
        progress.visibility = if (host == null || host.failed || value >= 100) View.GONE else View.VISIBLE
    }

    private fun hostLabel(origin: String): String = savedHosts.get(origin)?.name ?: origin

    private fun canShowDialog() = !(isFinishing || isDestroyed || clearingData)

    private fun confirmDataClearing() {
        if (LocalDataClearer.state.value == LocalDataClearer.State.CLEARING) return
        AlertDialog.Builder(this)
            .setTitle(R.string.clear_saved_hosts_title)
            .setMessage(R.string.clear_saved_hosts_confirmation)
            .setNegativeButton(R.string.clear_saved_hosts_cancel, null)
            .setPositiveButton(R.string.clear_saved_hosts_confirm) { _, _ -> startDataClearing() }
            .show()
    }

    private fun startDataClearing() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DELETE_BROWSING_DATA)) {
            formMessage.setText(if (clearingData) R.string.clear_saved_hosts_failed else R.string.clear_saved_hosts_unsupported)
            clearData.isEnabled = true
            return
        }
        showDataClearing()
        LocalDataClearer.start(applicationContext)
    }

    private fun showDataClearing() {
        clearingData = true
        permissionHost = null
        retryQueue = null
        if (::qrScanner.isInitialized) qrScanner.close()
        // Destroy every browsing context before deleting so no page can recreate cookies/storage.
        closeAllHosts()
        switcher.visibility = View.GONE
        switcherList.removeAllViews()
        savedList.removeAllViews()
        savedList.visibility = View.GONE
        savedHeading.visibility = View.GONE
        connection.visibility = View.VISIBLE
        resume.visibility = View.GONE
        progress.visibility = View.GONE
        address.setText("")
        address.isEnabled = false
        scanQr.isEnabled = false
        findViewById<Button>(R.id.connect_host).isEnabled = false
        clearData.isEnabled = false
        formMessage.setText(R.string.clear_saved_hosts_pending)
        formMessage.setTextColor(FOREGROUND)
        refreshSystemBars()
    }

    private fun finishDataClearing() {
        if (!clearingData) return
        clearingData = false
        address.isEnabled = true
        address.setText("")
        scanQr.isEnabled = true
        findViewById<Button>(R.id.connect_host).isEnabled = true
        clearData.isEnabled = true
        formMessage.setText(R.string.clear_saved_hosts_complete)
    }

    private fun requestQrScan() {
        if (clearingData) return
        if (!packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) {
            formMessage.setText(R.string.qr_scanner_no_camera)
            formMessage.setTextColor(WARNING)
            return
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            openQrScanner()
        } else {
            cameraPermission.launch(Manifest.permission.CAMERA)
        }
    }

    private fun onCameraPermissionResult(granted: Boolean) {
        if (clearingData || isDestroyed) return
        if (granted) {
            openQrScanner()
        } else {
            formMessage.setText(R.string.qr_scanner_permission_denied)
            formMessage.setTextColor(WARNING)
        }
    }

    private fun openQrScanner() {
        if (clearingData || isDestroyed) return
        hideIme()
        qrScanner.open()
        refreshSystemBars()
    }

    private fun onScannedEndpoint(endpoint: HostEndpoint) {
        if (clearingData || isDestroyed) return
        address.error = null
        address.setText(endpoint.origin)
        open(endpoint)
    }

    /** Shared entry point for instrumentation tests to exercise the exact post-decode pairing path. */
    internal fun onQrPayloadScanned(raw: String): Boolean {
        if (clearingData || isDestroyed) return false
        return when (val outcome = QrPairingParser.parse(raw)) {
            is QrScanOutcome.Valid -> {
                onScannedEndpoint(outcome.endpoint)
                true
            }
            is QrScanOutcome.Invalid -> {
                formMessage.text = getString(R.string.qr_scanner_invalid_prefix, outcome.reason)
                formMessage.setTextColor(WARNING)
                false
            }
        }
    }

    private fun openExternal(url: String) {
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)) }
        catch (_: ActivityNotFoundException) { notice("No browser is installed to open this link.") }
    }

    private fun notice(message: String) { Toast.makeText(this, message, Toast.LENGTH_LONG).show() }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        ViewCompat.requestApplyInsets(root)
        webView?.post { publishViewport() }
        refreshSystemBars()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean("connected", active != null)
        outState.putBoolean("queue", webView?.url == active?.viewOrigin?.plus(HostPolicy.AGENT_QUEUE) && active != null)
        // Only the digest of the canonical origin and pin, never a pairing code or sign-in.
        permissionHost?.let { outState.putString(ALERT_PERMISSION_HOST, it.key) }
        // Do not save WebView history, form values, pairing URLs, or DOM into the Activity bundle.
        super.onSaveInstanceState(outState)
    }

    override fun onResume() {
        super.onResume()
        hosts.values.forEach { it.view.onResume() }
        refreshSystemBars()
        val host = active ?: return
        val view = host.view
        val origin = host.viewOrigin
        view.post {
            if (host !== active || host.closed || host.failed || clearingData ||
                !HostPolicy.isTrusted(view.url, origin)) return@post
            publishViewport()
            view.evaluateJavascript("""
                (() => {
                  if (window !== window.top || location.origin !== ${org.json.JSONObject.quote(origin)}) return;
                  window.dispatchEvent(new Event('omp-android-chrome'));
                })();
            """.trimIndent(), null)
        }
    }
    override fun onPause() {
        hosts.values.forEach { it.view.onPause() }
        CookieManager.getInstance().flush()
        super.onPause()
    }
    override fun onStop() {
        if (::qrScanner.isInitialized && qrScanner.isOpen) qrScanner.close()
        super.onStop()
    }
    override fun onDestroy() {
        if (::qrScanner.isInitialized) qrScanner.destroy()
        closeAllHosts()
        if (::downloads.isInitialized) downloads.close()
        signInWorker.shutdownNow()
        pinnedWorker.shutdownNow()
        super.onDestroy()
    }

    private fun text(value: String, size: Int) = TextView(this).apply {
        text = value
        textSize = size.toFloat()
        setTextColor(FOREGROUND)
        setLineSpacing(dp(3).toFloat(), 1f)
        gravity = Gravity.CENTER_VERTICAL
    }
    private fun heading(value: String) = text(value, 18).apply { setTypeface(typeface, Typeface.BOLD) }
    private fun button(value: String, action: () -> Unit) = Button(this).apply {
        text = value
        isAllCaps = false
        minHeight = dp(48)
        setOnClickListener { action() }
    }
    private fun dialogText(value: String) = TextView(this).apply {
        text = value
        textSize = 14f
    }
    private fun nameField(value: String) = EditText(this).apply {
        id = R.id.save_host_name
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_WORDS
        filters = arrayOf(InputFilter.LengthFilter(SavedHostRules.MAX_NAME))
        isSaveEnabled = false
        setText(value)
        setSelection(text.length)
    }
    /** Never offered to autofill or saved into instance state; the app keeps it only through SavedSignIns. */
    private fun passwordField() = EditText(this).apply {
        id = R.id.sign_in_password
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
        filters = arrayOf(InputFilter.LengthFilter(MAX_PASSWORD))
        isSaveEnabled = false
    }
    private fun dialogBody(vararg views: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(24), dp(8), dp(24), 0)
        views.forEach { addView(it, LinearLayout.LayoutParams(-1, -2)) }
    }
    private fun spaced(top: Int = 12) = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(top) }
    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()

    companion object {
        private const val ALERT_PERMISSION_HOST = "alertPermissionHostKey"
        private const val MAX_LIVE_HOSTS = 4
        private const val MAX_PASSWORD = 1024
        private val MIME = Regex("[A-Za-z0-9!#$&^_.+-]+/[A-Za-z0-9!#$&^_.+-]+")
        private const val SIGN_IN_NOT_ACCEPTED =
            "The host did not accept this sign-in. Paste a fresh pairing link, or connect to a host with password sign-in enabled."
        private val CHROME_COLOR = Regex("#[0-9a-fA-F]{6}")
        private val BACKGROUND = Color.rgb(16, 24, 32)
        private val FOREGROUND = Color.rgb(238, 243, 247)
        private val MUTED = Color.rgb(163, 180, 192)
        private val WARNING = Color.rgb(243, 201, 132)
        private val SCRIM = Color.argb(0x99, 0, 0, 0)
    }
}
