package org.schwier.leoposta

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ConcurrentHashMap

internal class Scheduled(val token: String, val due: Long, val draft: Draft)

internal object Outbox {
    private const val JOB = 205702
    private fun prefs(c: Context) = c.getSharedPreferences("scheduled", Context.MODE_PRIVATE)
    private fun prefix(a: Account) = monitorKey(a, "scheduled") + "."
    private fun store(c: Context, token: String) = DraftStore(c, "scheduled-$token")
    private fun scheduler(c: Context) = c.getSystemService(JobScheduler::class.java)
    private fun id(token: String) = JOB + (token.hashCode() and 0x3fffffff)
    private val active = mutableSetOf<String>()

    fun indexed(c: Context, token: String) = prefs(c).contains(token)

    @Synchronized fun replaceAccounts(c: Context, next: List<Account>) {
        val removed = Vault.accounts(c) - next.toSet()
        check(removed.none { a -> active.any { it.startsWith(prefix(a)) } })
        Vault.replace(c, next)
    }

    private fun ownsJob(c: Context, token: String): Boolean {
        val job = scheduler(c).getPendingJob(id(token)) ?: return false
        return job.service == ComponentName(c, DeliveryJob::class.java) && job.extras.getString("token") == token
    }

    private fun unschedule(c: Context, token: String) {
        if (ownsJob(c, token)) scheduler(c).cancel(id(token))
    }

    private fun register(c: Context, token: String, due: Long) {
        val delay = (due - System.currentTimeMillis()).coerceAtLeast(0)
        val data = PersistableBundle().apply { putString("token", token) }
        val job = JobInfo.Builder(id(token), ComponentName(c, DeliveryJob::class.java))
            .setExtras(data).setMinimumLatency(delay).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true).build()
        check(scheduler(c).schedule(job) == JobScheduler.RESULT_SUCCESS)
    }

    @Synchronized fun queue(c: Context, a: Account, draft: Draft, due: Long) =
        enqueue(c, a, draft, due, false)

    @Synchronized fun queueFromCompose(c: Context, a: Account, draft: Draft, due: Long) =
        enqueue(c, a, draft, due, true)

    private fun enqueue(c: Context, a: Account, draft: Draft, due: Long, compose: Boolean): String {
        require(!draft.uncertain && due > System.currentTimeMillis())
        require(!Smime.protectedBody(draft.body))
        val token = generateSequence { prefix(a) + UUID.randomUUID() }.first { candidate ->
            prefs(c).all.keys.none { id(it) == id(candidate) } && scheduler(c).getPendingJob(id(candidate)) == null
        }
        val item = store(c, token)
        item.save(a, draft)
        try {
            if (compose) DraftStore(c).stageTransfer(a, draft, token, undo = false)
            register(c, token, due)
            check(prefs(c).edit().putLong(token, due).commit())
        } catch (e: Exception) {
            prefs(c).edit().remove(token).commit()
            unschedule(c, token)
            item.delete(a)
            throw e
        }
        if (compose) runCatching { DraftStore(c).clearTransfer(a, token) }
        return token
    }

    @Synchronized fun status(c: Context, a: Account, checkActive: () -> Unit): String {
        checkActive()
        val account = prefix(a)
        val entries = prefs(c).all.filterKeys { it.startsWith(account) }
        val checked = entries.entries.take(100).map { (token, value) ->
            checkActive()
            try {
                val due = value as? Long ?: 0L
                val running = token in active
                val uncertain = if (running) null else store(c, token).deliveryUncertain(a)
                val owned = due > 0 && !running && uncertain == false && ownsJob(c, token)
                deliveryCondition(due, uncertain, owned, running)
            } catch (e: java.util.concurrent.CancellationException) {
                throw e
            } catch (_: Exception) {
                DeliveryCondition.Damaged
            }
        }
        checkActive()
        return deliverySummary(checked, entries.size)
    }

    @Synchronized fun list(c: Context, a: Account) = prefs(c).all.keys.filter { it.startsWith(prefix(a)) }
        .mapNotNull { token ->
            val draft = store(c, token).read(a) ?: return@mapNotNull null
            val due = prefs(c).getLong(token, 0)
            if (!draft.uncertain && due > 0 && scheduler(c).getPendingJob(id(token)) == null) {
                runCatching { register(c, token, due) }
            }
            Scheduled(token, due, draft)
        }.sortedBy { it.due }

    @Synchronized fun undo(c: Context, a: Account, token: String) {
        require(token.startsWith(prefix(a)) && token !in active && indexed(c, token))
        val item = store(c, token)
        val draft = checkNotNull(item.read(a))
        check(!draft.uncertain && prefs(c).getLong(token, 0) > 0)
        DraftStore(c).stageTransfer(a, draft, token, undo = true)
        check(prefs(c).edit().remove(token).commit())
        runCatching { unschedule(c, token) }
        runCatching { item.delete(a) }
    }

    @Synchronized fun cancel(c: Context, a: Account, token: String, acceptUncertain: Boolean = false): Draft {
        require(token.startsWith(prefix(a)) && token !in active && indexed(c, token))
        val draft = checkNotNull(store(c, token).read(a))
        check(!draft.uncertain || acceptUncertain)
        DraftStore(c).clearTransfer(a, token)
        check(prefs(c).edit().remove(token).commit())
        unschedule(c, token)
        store(c, token).delete(a)
        return draft
    }

    @Synchronized fun remove(c: Context, a: Account) {
        for (token in prefs(c).all.keys.filter { it.startsWith(prefix(a)) }) {
            unschedule(c, token)
            prefs(c).edit().remove(token).commit()
            store(c, token).delete(a)
        }
    }

    fun dispatch(c: Context, token: String, current: () -> Boolean = { true }): Boolean {
        val a: Account
        val slot = store(c, token)
        val draft = synchronized(this) {
            if (!current() || !indexed(c, token)) return false
            a = Vault.accounts(c).singleOrNull { token.startsWith(prefix(it)) } ?: return false
            val due = prefs(c).getLong(token, 0)
            val item = slot.read(a) ?: return false
            if (token in active || item.uncertain || due <= 0) return false
            if (!canDispatch(due, System.currentTimeMillis(), item.uncertain)) return true
            DraftStore(c).clearTransfer(a, token)
            if (!current()) return false
            DraftStore(c).senders(a).resolve(item.sender)
            slot.beginSend(a, item)
            if (!current()) {
                slot.reconcile(a)
                return true
            }
            active.add(token)
            item
        }
        try {
            val filed = Mail.send(a, draft.to, draft.subject, draft.body, draft.folder, draft.uid,
                uploads = draft.uploads, cc = draft.cc, bcc = draft.bcc,
                replyMessageId = draft.messageId.ifBlank { null }, references = draft.references, richText = draft.richText,
                profile = DraftStore(c).senders(a), sender = draft.sender)
            synchronized(this) {
                if (filed) {
                    check(prefs(c).edit().remove(token).commit())
                    slot.delete(a)
                } else if (prefs(c).contains(token)) {
                    check(prefs(c).edit().putLong(token, -1).commit())
                }
            }
        } finally {
            synchronized(this) { active.remove(token) }
        }
        return false
    }
}

class DeliveryJob : JobService() {
    private val executor = Executors.newSingleThreadExecutor()
    private val pending = ConcurrentHashMap<Int, JobParameters>()

    override fun onStartJob(params: JobParameters): Boolean {
        val token = params.extras.getString("token") ?: return false
        pending[params.jobId] = params
        executor.execute {
            val retry = try {
                Outbox.dispatch(applicationContext, token) { pending[params.jobId] === params }
            } catch (_: Exception) {
                true
            }
            mainExecutor.execute { if (pending.remove(params.jobId, params)) jobFinished(params, retry) }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        pending.remove(params.jobId)
        return true
    }

    override fun onDestroy() {
        pending.clear()
        executor.shutdownNow()
        super.onDestroy()
    }
}
