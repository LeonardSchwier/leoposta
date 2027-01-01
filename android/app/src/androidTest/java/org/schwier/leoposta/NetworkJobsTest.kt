package org.schwier.leoposta

import android.Manifest
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.pm.PackageManager
import android.net.NetworkCapabilities
import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test

class NetworkJobsTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val scheduler = context.getSystemService(JobScheduler::class.java)
    private val account = Account("scheduled@example.test", "fixture", "localhost", "localhost", 19970, 19461)

    @Before fun requireDisposableEmulator() {
        check(Build.HARDWARE in setOf("ranchu", "goldfish"))
        check(context.packageName == "org.schwier.leoposta" && context.applicationInfo.targetSdkVersion >= 34)
        check(Vault.accounts(context).isEmpty() && !Vault.monitoring(context))
    }

    private fun jobs(service: Class<*>) = scheduler.allPendingJobs.filter {
        it.service.packageName == context.packageName && it.service.className == service.name
    }

    private fun verify(job: JobInfo) {
        assertTrue(job.isPersisted)
        assertTrue(job.requiredNetwork?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true)
        assertEquals(PackageManager.PERMISSION_GRANTED,
            context.packageManager.checkPermission(Manifest.permission.ACCESS_NETWORK_STATE, context.packageName))
    }

    @Test fun deferredMailHasOneNetworkJobAndCanBeTakenBack() {
        check(jobs(DeliveryJob::class.java).isEmpty())
        val draft = Draft("dest@example.test", "Later", "A note", null, null, emptyList(), false)
        val store = DraftStore(context)
        val due = System.currentTimeMillis() + 86_400_000L
        Vault.replace(context, listOf(account))
        try {
            check(store.read(account) == null)
            store.save(account, draft)
            val token = Outbox.queueFromCompose(context, account, draft, due)
            val job = jobs(DeliveryJob::class.java).single()
            verify(job)
            assertFalse(job.isPeriodic)
            assertTrue(job.minLatencyMillis > 0)
            assertEquals(token, job.extras.getString("token"))
            assertNull(store.read(account))
            assertEquals(due, Outbox.list(context, account).single().due)
            Outbox.undo(context, account, token)
            assertTrue(jobs(DeliveryJob::class.java).isEmpty())
            assertEquals(draft.body, store.read(account)?.body)
            assertTrue(Outbox.list(context, account).isEmpty())
        } finally {
            if (Vault.accounts(context) == listOf(account)) {
                Outbox.remove(context, account)
                store.delete(account)
                Vault.replace(context, emptyList())
            }
        }
    }

    @Test fun catchUpKeepsOnePeriodicNetworkJob() {
        check(jobs(MailCatchUp::class.java).isEmpty())
        check(context.allowedMail())
        val prefs = context.getSharedPreferences("alerts", 0)
        val hadSetting = prefs.contains("enabled")
        try {
            Vault.setMonitoring(context, true)
            MonitorPlan.schedule(context)
            val job = jobs(MailCatchUp::class.java).single()
            verify(job)
            assertTrue(job.isPeriodic)
            assertEquals(900_000L, job.intervalMillis)
            MonitorPlan.schedule(context)
            assertEquals(job.id, jobs(MailCatchUp::class.java).single().id)
            assertTrue(Vault.monitoring(context))
        } finally {
            try {
                MonitorPlan.cancel(context)
                InstrumentationRegistry.getInstrumentation().waitForIdleSync()
            } finally {
                if (hadSetting) Vault.setMonitoring(context, false)
                else check(prefs.edit().remove("enabled").commit())
            }
        }
        assertFalse(Vault.monitoring(context))
        assertEquals(hadSetting, prefs.contains("enabled"))
        assertTrue(jobs(MailCatchUp::class.java).isEmpty())
    }

    @Test fun snoozeKeepsBothNetworkChecksUntilRemoved() {
        check(jobs(SnoozeJob::class.java).isEmpty())
        val book = SnoozeBook(context, account)
        val due = System.currentTimeMillis() + 86_400_000L
        val rows = listOf(SnoozeRecord("later", "<later@example.test>", "INBOX", due))
        Vault.replace(context, listOf(account))
        try {
            check(book.read().isEmpty())
            SnoozeJobs.persist(context, due, book, rows)
            val both = jobs(SnoozeJob::class.java)
            assertEquals(2, both.size)
            both.forEach(::verify)
            assertEquals(900_000L, both.single { it.isPeriodic }.intervalMillis)
            val timed = both.single { !it.isPeriodic }
            assertTrue(timed.minLatencyMillis > 0)
            assertEquals(due, timed.extras.getLong("due"))
            assertEquals(rows, book.read())
            SnoozeJobs.schedule(context)
            assertEquals(both.map { it.id }.sorted(), jobs(SnoozeJob::class.java).map { it.id }.sorted())
        } finally {
            if (Vault.accounts(context) == listOf(account)) {
                book.remove()
                SnoozeJobs.schedule(context)
                Vault.replace(context, emptyList())
            }
        }
        assertTrue(jobs(SnoozeJob::class.java).isEmpty())
    }
}
