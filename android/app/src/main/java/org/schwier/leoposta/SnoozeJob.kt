package org.schwier.leoposta

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

internal object SnoozeJobs {
    private const val PERIODIC = 601
    private const val TIMED = 602
    private const val RETRY = 300_000L

    private fun job(c: Context, id: Int) = JobInfo.Builder(id, ComponentName(c, SnoozeJob::class.java))
        .setPersisted(true).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)

    @Synchronized fun persist(c: Context, at: Long, book: SnoozeBook, records: List<SnoozeRecord>) {
        arm(c, at)
        book.save(records)
    }

    private fun arm(c: Context, at: Long) {
        val scheduler = c.getSystemService(JobScheduler::class.java)
        if (scheduler.getPendingJob(PERIODIC) == null) {
            check(scheduler.schedule(job(c, PERIODIC).setPeriodic(900_000L).build()) == JobScheduler.RESULT_SUCCESS)
        }
        val pending = scheduler.getPendingJob(TIMED)
        if (pending != null && pending.extras.getLong("due", Long.MAX_VALUE) <= at) return
        val details = PersistableBundle().apply { putLong("due", at) }
        val delay = (at - System.currentTimeMillis()).coerceAtLeast(0)
        check(scheduler.schedule(job(c, TIMED).setExtras(details).setMinimumLatency(delay).build()) ==
            JobScheduler.RESULT_SUCCESS)
    }

    @Synchronized fun schedule(c: Context, afterPass: Boolean = false) {
        val now = System.currentTimeMillis()
        val accounts = Vault.accounts(c)
        val due = accounts.flatMap { SnoozeBook(c, it).read() }
            .filter { it.woken == 0L && it.refusals < 5 }
            .minOfOrNull { if (afterPass && it.until <= now) now + RETRY else it.until }
        if (due != null) arm(c, due)
        else {
            val scheduler = c.getSystemService(JobScheduler::class.java)
            scheduler.cancel(TIMED)
            scheduler.cancel(PERIODIC)
        }
    }
}

class SnoozeJob : JobService() {
    private val worker = Executors.newSingleThreadExecutor()
    private val running = ConcurrentHashMap<Int, JobParameters>()

    override fun onStartJob(params: JobParameters): Boolean {
        running[params.jobId] = params
        worker.execute {
            val ok = runCatching { Snooze.tick(applicationContext) { running[params.jobId] === params } }.isSuccess
            mainExecutor.execute {
                if (running.remove(params.jobId, params)) {
                    jobFinished(params, !ok)
                    if (ok) worker.execute { runCatching { SnoozeJobs.schedule(applicationContext, true) } }
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        running.remove(params.jobId)
        return true
    }

    override fun onDestroy() {
        running.clear()
        worker.shutdown()
        super.onDestroy()
    }
}
