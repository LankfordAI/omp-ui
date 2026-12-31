package ai.lankford.ompui.android

import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QrCodeDecoderTest {
    private val decoder = QrCodeDecoder()
    private val writer = QRCodeWriter()

    private fun renderLuma(
        payload: String,
        size: Int = 320,
        invert: Boolean = false,
    ): ByteArray {
        val matrix = writer.encode(payload, BarcodeFormat.QR_CODE, size, size)
        val out = ByteArray(size * size)
        val dark: Byte = if (invert) 0xF0.toByte() else 0x10.toByte()
        val light: Byte = if (invert) 0x10.toByte() else 0xF0.toByte()
        for (y in 0 until size) {
            val row = y * size
            for (x in 0 until size) {
                out[row + x] = if (matrix.get(x, y)) dark else light
            }
        }
        return out
    }

    @Test
    fun decodesPasswordAndTokenPairingLinks() {
        val fp = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        val passwordLink = "https://192.168.1.20:4677/?fp=$fp"
        val tokenLink = "https://192.168.1.20:4677/?t=0123456789abcdef0123456789abcdef&fp=$fp"

        assertEquals(passwordLink, decoder.decodeLuma(renderLuma(passwordLink), 320, 320))
        assertEquals(tokenLink, decoder.decodeLuma(renderLuma(tokenLink), 320, 320))
    }

    @Test
    fun decodesWithPaddedRowStrideAndShortFinalRow() {
        val payload = "https://192.168.1.20:4677/?fp=sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        val size = 300
        val rowStride = 336
        val compact = renderLuma(payload, size)
        // Simulate HAL omitting trailing stride padding on the final row.
        val padded = ByteArray((size - 1) * rowStride + size)
        for (y in 0 until size) {
            System.arraycopy(compact, y * size, padded, y * rowStride, size)
        }

        assertEquals(payload, decoder.decodeLuma(padded, size, size, rowStride = rowStride))
    }

    @Test
    fun decodesWithPixelStrideTwo() {
        val payload = "https://10.0.0.5:4677/?fp=sha256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"
        val size = 280
        val pixelStride = 2
        val rowStride = size * pixelStride + 16
        val compact = renderLuma(payload, size)
        val interleaved = ByteArray((size - 1) * rowStride + (size - 1) * pixelStride + 1)
        for (y in 0 until size) {
            for (x in 0 until size) {
                interleaved[y * rowStride + x * pixelStride] = compact[y * size + x]
            }
        }

        assertEquals(
            payload,
            decoder.decodeLuma(interleaved, size, size, rowStride = rowStride, pixelStride = pixelStride),
        )
    }

    @Test
    fun decodesInvertedPolarity() {
        val payload = "https://192.168.1.20:4677/?fp=sha256:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC"
        assertEquals(payload, decoder.decodeLuma(renderLuma(payload, invert = true), 320, 320))
    }

    @Test
    fun returnsNullForBlankAndMalformedBuffers() {
        assertNull(decoder.decodeLuma(ByteArray(128 * 128) { 0x80.toByte() }, 128, 128))
        assertNull(decoder.decodeLuma(ByteArray(10), 0, 10))
        assertNull(decoder.decodeLuma(ByteArray(10), 10, 0))
        assertNull(decoder.decodeLuma(ByteArray(10), 10, 10, rowStride = 5))
        assertNull(decoder.decodeLuma(ByteArray(10), 10, 10, pixelStride = 0))
        assertNull(decoder.decodeLuma(ByteArray(50), 10, 10, rowStride = 10))

        // Reusable oversized buffer whose current frame length is shorter than requiredSize must not decode stale bytes.
        val payload = "https://192.168.1.20:4677/?fp=sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        val valid = renderLuma(payload, 320)
        assertNull(decoder.decodeLuma(valid, 320, 320, yPlaneLength = valid.size - 1))
        assertNull(decoder.decodeLuma(valid, 320, 320, yPlaneLength = valid.size + 1))
    }
}
