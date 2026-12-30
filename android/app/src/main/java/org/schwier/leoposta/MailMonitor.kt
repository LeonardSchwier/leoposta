package org.schwier.leoposta

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.SystemClock
import com.sun.mail.imap.IMAPFolder
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.mail.AuthenticationFailedException
import javax.mail.Folder
import kotlin.random.Random

internal fun checkpoint(value: String?): Pair<Long, Long>? {
    val generation = value?.substringBefore(':')?.toLongOrNull() ?: return null
    val uid = value.substringAfter(':', "").toLongOrNull() ?: return null
    return if (generation in 1..0xffffffffL && uid in 0..0xffffffffL) generation to uid else null
}

internal fun retrySeconds(failures: Int): Long {
    val minimum = 5L shl failures.coerceIn(0, 6)
    return Random.nextLong(minimum, minimum * 2 + 1)
}

class MailMonitor : Service() {
    private val workers = Executors.newFixedThreadPool(3)
    private val timer = Executors.newScheduledThreadPool(2)
    private val watches = mutableListOf<Watch>()
    private val notifications by lazy { getSystemService(NotificationManager::class.java) }

    override fun onBind(intent: Intent?) = null

    override fun onTimeout(startId: Int, fgsType: Int) {
        cancelWatches()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        cancelWatches()
        if (intent?.action == "stop" || !allowedMail() || !Vault.monitoring(this)) {
            disable()
            return START_NOT_STICKY
        }
        try {
            notifications.createNotificationChannels(listOf(
                NotificationChannel("monitor", "Mailüberwachung", NotificationManager.IMPORTANCE_LOW),
                NotificationChannel("mail", "Neue E-Mail", NotificationManager.IMPORTANCE_DEFAULT)
            ))
            val stop = PendingIntent.getService(
                this, 1, Intent(this, MailMonitor::class.java).setAction("stop"),
                PendingIntent.FLAG_IMMUTABLE
            )
            latestStart = startId
            val status = notice("monitor", "Mailüberwachung aktiv").setOngoing(true)
                .addAction(Notification.Action.Builder(null, "Beenden", stop).build())
            startForeground(1, status.build())
            MonitorPlan.schedule(this)
            workers.execute {
                val targets = runCatching {
                    val accounts = Vault.accounts(this).filterNot { MonitorPlan.paused(this, it) }
                    val folders = accounts.map { a -> MonitorPlan.folders(this, a).map { a to it } }
                    (0 until (folders.maxOfOrNull { it.size } ?: 0)).flatMap { index ->
                        folders.mapNotNull { it.getOrNull(index) }
                    }
                }.getOrNull()
                mainExecutor.execute install@{
                    if (startId != latestStart || !Vault.monitoring(this)) return@install
                    if (targets.isNullOrEmpty()) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    } else {
                        if (targets.size > 3) notifications.notify(1,
                            status.setContentTitle("Weitere Ordner werden regelmäßig geprüft").build())
                        for ((account, name) in targets.take(3)) {
                            val watch = Watch(account, name)
                            watches.add(watch)
                            workers.execute(watch)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            disable()
        }
        return START_NOT_STICKY
    }

    private var latestStart = 0

    private fun cancelWatches() {
        latestStart = -1
        watches.forEach { it.cancel() }
        watches.clear()
        notifications.cancel(3)
    }

    private fun disable() {
        MonitorPlan.cancel(this)
        cancelWatches()
        Vault.setMonitoring(this, false)
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        latestStart = -1
        cancelWatches()
        workers.shutdownNow()
        timer.shutdown()
        super.onDestroy()
    }

    private inner class Watch(private val account: Account, private val name: String) : Runnable {
        private val id = monitorKey(account, name)
        private var interrupted = false
        @Volatile private var cancelled = false
        @Volatile private var inbox: IMAPFolder? = null
        @Volatile private var thread: Thread? = null

        fun cancel() {
            cancelled = true
            thread?.interrupt()
            inbox?.let { folder -> timer.execute { runCatching { folder.forceClose() } } }
        }

        override fun run() {
            thread = Thread.currentThread()
            var failures = 0
            try {
                while (!cancelled) {
                    val started = SystemClock.elapsedRealtime()
                    try {
                        listen()
                    } catch (_: AuthenticationFailedException) {
                        if (cancelled) return
                        runCatching { MonitorPlan.pause(this@MailMonitor, account) }
                        mainExecutor.execute {
                            if (!cancelled) {
                                val failed = watches.filter { it.account == account }
                                failed.forEach { it.cancel() }
                                watches.removeAll(failed)
                                if (watches.isEmpty()) {
                                    stopForeground(STOP_FOREGROUND_REMOVE)
                                    stopSelf()
                                } else if (allowedMail()) {
                                    notifications.notify(3, notice("monitor", "Anmeldung erforderlich").build())
                                }
                            }
                        }
                        return
                    } catch (_: Exception) {
                        if (cancelled) return
                        degraded()
                    }
                    if (SystemClock.elapsedRealtime() - started > 60_000) failures = 0
                    if (!cancelled) TimeUnit.SECONDS.sleep(retrySeconds(failures++))
                }
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            } finally {
                thread = null
            }
        }

        private fun degraded() {
            mainExecutor.execute {
                if (!cancelled && allowedMail()) runCatching {
                    interrupted = true
                    notifications.notify(3, notice("monitor", "Mailüberwachung unterbrochen").build())
                }
            }
        }

        private fun recovered() {
            mainExecutor.execute {
                if (!cancelled && interrupted) {
                    interrupted = false
                    if (watches.none { it.interrupted }) notifications.cancel(3)
                }
            }
        }

        private fun listen() {
            Mail.connect(account, monitor = true).use { store ->
                if (cancelled) return
                val folder = store.getFolder(name) as IMAPFolder
                inbox = folder
                try {
                    folder.open(Folder.READ_ONLY)
                    if (cancelled) return
                    val idle = store.hasCapability("IDLE")
                    var initial = true
                    val renewal = timer.schedule({ runCatching { folder.forceClose() } }, 25, TimeUnit.MINUTES)
                    try {
                        while (!cancelled) {
                            if (!allowedMail()) {
                                mainExecutor.execute { if (!cancelled) disable() }
                                return
                            }
                            reconcile(folder, id) { !cancelled }
                            if (initial) {
                                recovered()
                                initial = false
                            }
                            if (idle) folder.idle(true) else {
                                TimeUnit.MINUTES.sleep(2)
                                if (!folder.isOpen) return
                            }
                        }
                    } finally {
                        renewal.cancel(false)
                    }
                } finally {
                    inbox = null
                    runCatching { folder.close(false) }
                }
            }
        }

    }
}
