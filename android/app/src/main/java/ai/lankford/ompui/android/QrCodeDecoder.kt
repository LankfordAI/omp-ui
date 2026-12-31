package ai.lankford.ompui.android

import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

internal class QrCodeDecoder {
    private val reader = QRCodeReader()
    private val hints = mapOf(
        DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
        DecodeHintType.CHARACTER_SET to "UTF-8",
        DecodeHintType.TRY_HARDER to true,
    )
    private var compactBuffer = ByteArray(0)

    fun decodeLuma(
        yPlane: ByteArray,
        width: Int,
        height: Int,
        rowStride: Int = width,
        pixelStride: Int = 1,
        yPlaneLength: Int = yPlane.size,
    ): String? {
        if (width <= 0 || height <= 0 || pixelStride <= 0 || yPlaneLength <= 0) return null
        if (yPlaneLength > yPlane.size) return null
        val minRowBytes = (width - 1).toLong() * pixelStride + 1L
        if (rowStride.toLong() < minRowBytes) return null
        val requiredSize = (height - 1).toLong() * rowStride + minRowBytes
        if (yPlaneLength.toLong() < requiredSize) return null

        val data = if (rowStride == width && pixelStride == 1) {
            yPlane
        } else {
            val total = width * height
            if (compactBuffer.size < total) {
                compactBuffer = ByteArray(total)
            }
            if (pixelStride == 1) {
                for (row in 0 until height) {
                    System.arraycopy(yPlane, row * rowStride, compactBuffer, row * width, width)
                }
            } else {
                var dst = 0
                for (row in 0 until height) {
                    var src = row * rowStride
                    for (col in 0 until width) {
                        compactBuffer[dst++] = yPlane[src]
                        src += pixelStride
                    }
                }
            }
            compactBuffer
        }

        val source = PlanarYUVLuminanceSource(
            data,
            width,
            height,
            0,
            0,
            width,
            height,
            false,
        )

        return tryDecode(BinaryBitmap(HybridBinarizer(source)))
            ?: tryDecode(BinaryBitmap(GlobalHistogramBinarizer(source)))
            ?: tryDecode(BinaryBitmap(HybridBinarizer(source.invert())))
    }

    private fun tryDecode(bitmap: BinaryBitmap): String? = try {
        reader.decode(bitmap, hints).text
    } catch (_: ReaderException) {
        null
    } finally {
        reader.reset()
    }
}
