package ai.lankford.ompui.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.SystemClock
import android.util.Size
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.FocusMeteringAction
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

internal class QrScannerOverlay(
    private val activity: ComponentActivity,
    private val onValidScan: (HostEndpoint) -> Unit,
    private val onClosed: () -> Unit,
) {
    val view: FrameLayout
    private val previewView: PreviewView
    private val torchButton: Button
    private val statusText: TextView

    private val decoder = QrCodeDecoder()
    private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "omp-ui-qr-analysis").apply { isDaemon = true }
    }
    private val delivered = AtomicBoolean(false)
    private var openGeneration = 0
    private var cameraProvider: ProcessCameraProvider? = null
    private var camera: Camera? = null
    private var torchEnabled = false
    private var lastInvalidStatusAtMs = 0L
    private var planeBuffer = ByteArray(0)

    val isOpen: Boolean
        get() = view.visibility == View.VISIBLE

    init {
        view = FrameLayout(activity).apply {
            id = R.id.qr_scanner_overlay
            setBackgroundColor(Color.BLACK)
            visibility = View.GONE
            isClickable = true
            isFocusable = true
            isSaveEnabled = false
        }

        previewView = PreviewView(activity).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
            setOnTouchListener { v, event ->
                if (event.action == MotionEvent.ACTION_UP) {
                    focusAt(event.x, event.y)
                    v.performClick()
                }
                true
            }
        }
        view.addView(previewView, FrameLayout.LayoutParams(-1, -1))

        view.addView(ReticleView(activity), FrameLayout.LayoutParams(-1, -1))

        val topBar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(0xB30F1115.toInt())
            setPadding(dp(16), dp(12), dp(16), dp(12))
        }
        val title = TextView(activity).apply {
            text = activity.getString(R.string.qr_scanner_title)
            setTextColor(0xFFF3F5F7.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        }
        topBar.addView(title, LinearLayout.LayoutParams(0, -2, 1f))

        torchButton = Button(activity).apply {
            id = R.id.qr_scanner_torch
            text = activity.getString(R.string.qr_scanner_torch_on)
            visibility = View.GONE
            isAllCaps = false
            setOnClickListener { toggleTorch() }
        }
        topBar.addView(torchButton, LinearLayout.LayoutParams(-2, -2).apply {
            marginEnd = dp(8)
        })

        val cancelButton = Button(activity).apply {
            id = R.id.qr_scanner_cancel
            text = activity.getString(R.string.qr_scanner_cancel)
            isAllCaps = false
            setOnClickListener { close() }
        }
        topBar.addView(cancelButton, LinearLayout.LayoutParams(-2, -2))

        view.addView(topBar, FrameLayout.LayoutParams(-1, -2, Gravity.TOP))

        statusText = TextView(activity).apply {
            id = R.id.qr_scanner_status
            text = activity.getString(R.string.qr_scanner_prompt)
            setTextColor(0xFFF3F5F7.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(0xCC0F1115.toInt())
            setPadding(dp(20), dp(16), dp(20), dp(20))
        }
        view.addView(statusText, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
    }

    fun open() {
        openGeneration++
        val generation = openGeneration
        delivered.set(false)
        torchEnabled = false
        lastInvalidStatusAtMs = 0L
        torchButton.visibility = View.GONE
        torchButton.text = activity.getString(R.string.qr_scanner_torch_on)
        statusText.text = activity.getString(R.string.qr_scanner_prompt)
        statusText.setTextColor(0xFFF3F5F7.toInt())
        view.visibility = View.VISIBLE

        val providerFuture = ProcessCameraProvider.getInstance(activity)
        providerFuture.addListener(
            {
                if (generation != openGeneration || activity.isDestroyed || !isOpen) return@addListener
                val provider = try {
                    providerFuture.get()
                } catch (_: Exception) {
                    showCameraError(R.string.qr_scanner_camera_error)
                    return@addListener
                }
                cameraProvider = provider
                bindCamera(provider, generation)
            },
            ContextCompat.getMainExecutor(activity),
        )
    }

    fun close() {
        val wasOpen = isOpen
        openGeneration++
        delivered.set(true)
        if (torchEnabled) {
            camera?.cameraControl?.enableTorch(false)
            torchEnabled = false
        }
        try {
            cameraProvider?.unbindAll()
        } catch (_: Exception) {
            // Best-effort unbind during teardown.
        }
        camera = null
        torchButton.visibility = View.GONE
        view.visibility = View.GONE
        if (wasOpen) onClosed()
    }

    fun destroy() {
        close()
        analysisExecutor.shutdownNow()
    }

    private fun bindCamera(provider: ProcessCameraProvider, generation: Int) {
        val selector = when {
            provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
            provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
            else -> {
                showCameraError(R.string.qr_scanner_no_camera)
                return
            }
        }

        val preview = Preview.Builder().build().also {
            it.surfaceProvider = previewView.surfaceProvider
        }
        val resolutionSelector = ResolutionSelector.Builder()
            .setResolutionStrategy(
                ResolutionStrategy(
                    Size(1280, 720),
                    ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER,
                ),
            )
            .build()
        val analysis = ImageAnalysis.Builder()
            .setResolutionSelector(resolutionSelector)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
            .build()
            .also { useCase ->
                useCase.setAnalyzer(analysisExecutor) { image ->
                    analyzeFrame(image, generation)
                }
            }

        try {
            provider.unbindAll()
            val bound = provider.bindToLifecycle(activity, selector, preview, analysis)
            camera = bound
            val hasFlash = bound.cameraInfo.hasFlashUnit()
            torchButton.visibility = if (hasFlash) View.VISIBLE else View.GONE
        } catch (_: Exception) {
            showCameraError(R.string.qr_scanner_camera_error)
        }
    }

    private fun analyzeFrame(image: ImageProxy, generation: Int) {
        try {
            if (delivered.get() || generation != openGeneration) return
            val plane = image.planes.firstOrNull() ?: return
            val buffer = plane.buffer
            val remaining = buffer.remaining()
            if (remaining <= 0) return
            if (planeBuffer.size < remaining) {
                planeBuffer = ByteArray(remaining)
            }
            buffer.get(planeBuffer, 0, remaining)
            val raw = decoder.decodeLuma(
                yPlane = planeBuffer,
                width = image.width,
                height = image.height,
                rowStride = plane.rowStride,
                pixelStride = plane.pixelStride,
                yPlaneLength = remaining,
            ) ?: return

            when (val outcome = QrPairingParser.parse(raw)) {
                is QrScanOutcome.Valid -> {
                    if (delivered.compareAndSet(false, true)) {
                        activity.runOnUiThread {
                            if (generation != openGeneration || activity.isDestroyed) return@runOnUiThread
                            close()
                            onValidScan(outcome.endpoint)
                        }
                    }
                }
                is QrScanOutcome.Invalid -> {
                    val now = SystemClock.uptimeMillis()
                    if (now - lastInvalidStatusAtMs >= INVALID_STATUS_THROTTLE_MS) {
                        lastInvalidStatusAtMs = now
                        activity.runOnUiThread {
                            if (generation != openGeneration || !isOpen) return@runOnUiThread
                            statusText.text = activity.getString(
                                R.string.qr_scanner_invalid_prefix,
                                outcome.reason,
                            )
                            statusText.setTextColor(0xFFF3C97A.toInt())
                        }
                    }
                }
            }
        } finally {
            image.close()
        }
    }

    private fun toggleTorch() {
        val activeCamera = camera ?: return
        if (!activeCamera.cameraInfo.hasFlashUnit()) return
        val next = !torchEnabled
        torchEnabled = next
        activeCamera.cameraControl.enableTorch(next)
        torchButton.text = activity.getString(
            if (next) R.string.qr_scanner_torch_off else R.string.qr_scanner_torch_on,
        )
    }

    private fun focusAt(x: Float, y: Float) {
        val activeCamera = camera ?: return
        val point = previewView.meteringPointFactory.createPoint(x, y)
        val action = FocusMeteringAction.Builder(point).build()
        activeCamera.cameraControl.startFocusAndMetering(action)
    }

    private fun showCameraError(stringRes: Int) {
        statusText.text = activity.getString(stringRes)
        statusText.setTextColor(0xFFF3C97A.toInt())
    }

    private fun dp(value: Int): Int =
        (value * activity.resources.displayMetrics.density).toInt()

    private class ReticleView(context: Context) : View(context) {
        private val scrimPaint = Paint().apply {
            color = 0x80000000.toInt()
            style = Paint.Style.FILL
        }
        private val cornerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0xFF8FC3E0.toInt()
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeWidth = 3f * context.resources.displayMetrics.density
        }
        private val box = RectF()
        private val maxBoxPx = 280f * context.resources.displayMetrics.density
        private val cornerLenPx = 24f * context.resources.displayMetrics.density

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            if (w <= 0f || h <= 0f) return
            val side = minOf(minOf(w, h) * 0.65f, maxBoxPx)
            val left = (w - side) / 2f
            val top = (h - side) / 2f
            val right = left + side
            val bottom = top + side
            box.set(left, top, right, bottom)

            // Scrim outside reticle cutout.
            canvas.drawRect(0f, 0f, w, top, scrimPaint)
            canvas.drawRect(0f, bottom, w, h, scrimPaint)
            canvas.drawRect(0f, top, left, bottom, scrimPaint)
            canvas.drawRect(right, top, w, bottom, scrimPaint)

            val c = cornerLenPx
            // Top-left
            canvas.drawLine(left, top + c, left, top, cornerPaint)
            canvas.drawLine(left, top, left + c, top, cornerPaint)
            // Top-right
            canvas.drawLine(right - c, top, right, top, cornerPaint)
            canvas.drawLine(right, top, right, top + c, cornerPaint)
            // Bottom-left
            canvas.drawLine(left, bottom - c, left, bottom, cornerPaint)
            canvas.drawLine(left, bottom, left + c, bottom, cornerPaint)
            // Bottom-right
            canvas.drawLine(right - c, bottom, right, bottom, cornerPaint)
            canvas.drawLine(right, bottom, right, bottom - c, cornerPaint)
        }
    }

    private companion object {
        const val INVALID_STATUS_THROTTLE_MS = 600L
    }
}
