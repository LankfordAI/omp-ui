package ai.lankford.ompui.android

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit

class AgentAlertWorker(context: Context, parameters: WorkerParameters) : Worker(context, parameters) {
    @Volatile private var transport: PinnedHostTransport? = null

    override fun doWork(): Result {
        val key = inputData.getString(HOST) ?: return Result.failure()
        val alerts = AgentAlerts(applicationContext)
        val check = alerts.beginCheck(key) ?: return Result.success()
        return try {
            val page = PinnedHostTransport(check.host.origin, check.host.pin).use { client ->
                transport = client
                if (isStopped) return Result.success()
                AgentAlertProtocol.poll(client, check.token, check.after)
            }
            if (!isStopped) alerts.finishCheck(check, page)
            Result.success()
        } catch (error: Exception) {
            // TLS pin changes are terminal. Never re-pair automatically, redirect, or fall back to HTTP.
            if (generateSequence<Throwable>(error) { it.cause }.any { it is PinnedCertificateMismatchException }) {
                if (!isStopped) alerts.finishCheck(check, null)
                Result.success()
            } else Result.retry()
        } finally {
            transport = null
        }
    }

    override fun onStopped() {
        transport?.close()
    }

    internal companion object {
        const val TAG = "agent-alerts"
        const val HOST = "host-key"
        fun name(key: String) = "$TAG:$key"

        fun schedule(context: Context, host: AlertHost) {
            val request = PeriodicWorkRequestBuilder<AgentAlertWorker>(15, TimeUnit.MINUTES)
                .setInitialDelay(15, TimeUnit.MINUTES)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setInputData(workDataOf(HOST to host.key))
                .addTag(TAG)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(name(host.key), ExistingPeriodicWorkPolicy.KEEP, request)
        }
    }
}
