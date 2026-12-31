package org.schwier.leoposta

import android.Manifest
import android.app.*
import android.app.job.*
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import com.sun.mail.imap.IMAPFolder
import org.json.JSONArray
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.Future
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.mail.AuthenticationFailedException
import javax.mail.FetchProfile
import javax.mail.Flags
import javax.mail.Folder

internal fun unreadSince(previous: Long, latest: Long, unread: (LongRange) -> Boolean): Boolean {
    var start = previous + 1
    while (start <= latest) {
        val end = minOf(start + 255, latest)
        if (unread(start..end)) return true
        start = end + 1
    }
    return false
}

internal fun monitorKey(a: Account, folder: String): String {
    val id = "${a.imap}:${a.imapPort}\u0000${a.email}\u0000$folder"
    fun hash(value: String) = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
        .joinToString("") { "%02x".format(it) }
    return hash(id.substringBeforeLast('\u0000')) + "." + hash(id)
}

internal fun Context.allowedMail(): Boolean {
    val manager = getSystemService(NotificationManager::class.java)
    return manager.areNotificationsEnabled() &&
        manager.getNotificationChannel("mail")?.importance != NotificationManager.IMPORTANCE_NONE &&
        (Build.VERSION.SDK_INT < 33 ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED)
}

internal fun Context.notice(
    channel: String, title: String,
    open: PendingIntent = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
): Notification.Builder {
    return Notification.Builder(this, channel).setSmallIcon(R.drawable.ic_mail)
        .setVisibility(Notification.VISIBILITY_SECRET).setContentIntent(open).setContentTitle(title)
}

internal object MonitorPlan {
    private const val JOB = 419
    private fun prefs(c: Context) = c.getSharedPreferences("alerts", 0)
    private fun key(a: Account) = "folders-" + monitorKey(a, "")
    private fun pausedKey(a: Account) = "paused-" + monitorKey(a, "")
    fun paused(c: Context, a: Account) = prefs(c).getBoolean(pausedKey(a), false)

    private val selections = MonitorSelections()

    @Synchronized fun selection(c: Context, a: Account) = selections.read(key(a), folders(c, a))

    @Synchronized fun pause(
        c: Context, a: Account, selection: MonitorSelection, commit: (() -> Unit) -> Boolean
    ): Boolean {
        if (!selections.current(key(a), selection) || Vault.keyFor(c, a) == null) return false
        if (!Vault.monitoring(c) || !c.allowedMail()) return false
        val change = prefs(c).edit().putBoolean(pausedKey(a), true)
        if (!commit { change.apply() }) return false
        val prefix = monitorKey(a, "").substringBefore('.') + "."
        MailAlerts.clear(c) { it.startsWith(prefix) }
        return true
    }

    private fun cipher(c: Context, a: Account, iv: ByteArray? = null) =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            val secret = checkNotNull(Vault.keyFor(c, a))
            if (iv == null) init(Cipher.ENCRYPT_MODE, secret)
            else init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, iv))
            updateAAD(key(a).toByteArray())
        }

    @Synchronized fun folders(c: Context, a: Account): Set<String> {
        val encoded = prefs(c).getString(key(a), null) ?: return setOf("INBOX")
        val bytes = Base64.getDecoder().decode(encoded)
        val plain = cipher(c, a, bytes.copyOfRange(0, 12)).doFinal(bytes, 12, bytes.size - 12)
        val array = JSONArray(plain.decodeToString())
        return List(array.length()) { array.getString(it) }.toSet()
    }

    @Synchronized fun save(c: Context, a: Account, selected: Set<String>) {
        val removed = folders(c, a) - selected
        val encrypt = cipher(c, a)
        val bytes = encrypt.iv + encrypt.doFinal(JSONArray(selected.toList()).toString().toByteArray())
        selections.invalidate(key(a))
        check(prefs(c).edit().remove(pausedKey(a)).putString(key(a), Base64.getEncoder().encodeToString(bytes)).commit())
        val edit = c.getSharedPreferences("inbox_positions", 0).edit()
        val keys = removed.mapTo(mutableSetOf()) { monitorKey(a, it) }
        keys.forEach { edit.remove(it) }
        edit.apply()
        MailAlerts.clear(c) { it in keys }
    }

    @Synchronized fun remove(c: Context, a: Account) {
        selections.invalidate(key(a))
        val positions = c.getSharedPreferences("inbox_positions", 0)
        val edit = positions.edit()
        val prefix = monitorKey(a, "").substringBefore('.') + "."
        positions.all.keys.filter { it.startsWith(prefix) }.forEach { edit.remove(it) }
        edit.apply()
        prefs(c).edit().remove(key(a)).remove(pausedKey(a)).apply()
        MailAlerts.clear(c) { it.startsWith(prefix) }
    }

    fun schedule(c: Context) {
        val scheduler = c.getSystemService(JobScheduler::class.java)
        if (scheduler.getPendingJob(JOB) != null) return
        val job = JobInfo.Builder(JOB, ComponentName(c, MailCatchUp::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true).setPeriodic(15 * 60_000L).build()
        check(scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS)
    }

    fun cancel(c: Context) {
        c.getSystemService(JobScheduler::class.java).cancel(JOB)
        MailAlerts.clear(c) { true }
        c.getSystemService(NotificationManager::class.java).cancel(2)
    }
}

internal fun Context.reconcile(folder: IMAPFolder, account: Account, name: String, active: () -> Boolean) {
    val id = monitorKey(account, name)
    val positions = getSharedPreferences("inbox_positions", 0)
    val generation = folder.uidValidity
    val count = folder.messageCount
    val latest = if (count == 0) 0L else folder.getUID(folder.getMessage(count))
    check(generation in 1..0xffffffffL && (count == 0 || latest in 1..0xffffffffL))
    val old = checkpoint(positions.getString(id, null))
    val previous = old?.second ?: 0L
    val oldGeneration = old?.first ?: 0L
    if (generation == oldGeneration && latest <= previous) return
    val arrival = Cursor.advance(previous, generation, oldGeneration, latest)
    val unread = if (arrival < 0) false else if (latest - previous > count * 2L) {
        var end = count
        var found = false
        while (end > 0) {
            check(active())
            val start = maxOf(1, end - 255)
            val batch = folder.getMessages(start, end)
            folder.fetch(batch, FetchProfile().apply {
                add(javax.mail.UIDFolder.FetchProfileItem.UID)
                add(FetchProfile.Item.FLAGS)
            })
            found = batch.any {
                !it.isExpunged && folder.getUID(it) in (previous + 1)..latest && !it.isSet(Flags.Flag.SEEN)
            }
            if (found || folder.getUID(batch.first()) <= previous) break
            end = start - 1
        }
        found
    } else unreadSince(previous, latest) { range ->
        check(active())
        val messages = folder.getMessagesByUID(range.first, range.last)
        folder.fetch(messages, FetchProfile().apply { add(FetchProfile.Item.FLAGS) })
        messages.any { !it.isExpunged && !it.isSet(Flags.Flag.SEEN) }
    }
    synchronized(MonitorPlan) {
        if (!active() || !Vault.monitoring(this) || !allowedMail()) return
        if (checkpoint(positions.getString(id, null)) != old) return
        if (account !in Vault.accounts(this) || MonitorPlan.paused(this, account) ||
            name !in MonitorPlan.folders(this, account)) return
        if (generation != oldGeneration) MailAlerts.clear(this) { it == id }
        if (unread) MailAlerts.publish(this, id)
        check(positions.edit().putString(id, "$generation:$latest").commit())
    }
}

class MailCatchUp : JobService() {
    private val worker = Executors.newSingleThreadExecutor()
    private val runs = MonitorJobs<JobParameters> { it.jobId }
    private var running: Future<*>? = null

    override fun onStartJob(params: JobParameters): Boolean {
        if (!Vault.monitoring(this) || !allowedMail()) {
            Vault.setMonitoring(this, false)
            MonitorPlan.cancel(this)
            return false
        }
        runs.begin(params)
        running = worker.submit {
            try {
                for (a in Vault.accounts(this)) {
                    if (!runs.active(params) || !Vault.monitoring(this) || !allowedMail()) break
                    if (MonitorPlan.paused(this, a)) continue
                    val selection = runCatching { MonitorPlan.selection(this, a) }.getOrNull() ?: continue
                    try {
                        OfflineFlags(this).replay(a)
                        val folders = selection.folders
                        if (folders.isEmpty()) continue
                        Mail.connect(a).use { store ->
                            for (name in folders) {
                                if (!runs.active(params) || !Vault.monitoring(this) || !allowedMail()) break
                                val folder = store.getFolder(name) as IMAPFolder
                                try {
                                    folder.open(Folder.READ_ONLY)
                                    reconcile(folder, a, name) { runs.active(params) }
                                } catch (e: AuthenticationFailedException) {
                                    throw e
                                } catch (_: Exception) {
                                } finally {
                                    runCatching { folder.close(false) }
                                }
                            }
                        }
                    } catch (_: AuthenticationFailedException) {
                        runCatching {
                            MonitorPlan.pause(this, a, selection) { write -> runs.commit(params, write) }
                        }
                    } catch (_: Exception) {
                    }
                }
            } finally {
                mainExecutor.execute {
                    if (runs.end(params)) {
                        running = null
                        jobFinished(params, false)
                    }
                }
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        if (runs.stop(params)) {
            running?.cancel(true)
            running = null
        }
        return false
    }

    override fun onDestroy() {
        runs.clear()
        worker.shutdownNow()
        super.onDestroy()
    }
}
