package ai.lankford.ompui.android

internal sealed class QrScanOutcome {
    data class Valid(val endpoint: HostEndpoint) : QrScanOutcome()
    data class Invalid(val reason: String) : QrScanOutcome()
}

internal object QrPairingParser {
    fun parse(raw: String): QrScanOutcome = try {
        QrScanOutcome.Valid(HostPolicy.endpoint(raw))
    } catch (error: IllegalArgumentException) {
        QrScanOutcome.Invalid(error.message ?: "This QR code is not a valid omp-ui pairing link.")
    }
}
