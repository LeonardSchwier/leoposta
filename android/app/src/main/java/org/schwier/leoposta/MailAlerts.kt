package org.schwier.leoposta

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent

internal object MailAlerts {
    private const val ID = 2
    private const val FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_ONE_SHOT

    private fun prefs(c: Context) = c.getSharedPreferences("mail_actions", Context.MODE_PRIVATE)

    private fun intent(c: Context, record: AlertRecord) = Intent(c, MainActivity::class.java)
        .setAction(AlertLaunch.ACTION)
        .setIdentifier(record.ticket)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun invalidate(c: Context, record: AlertRecord) {
        PendingIntent.getActivity(c, 0, intent(c, record), FLAGS or PendingIntent.FLAG_NO_CREATE)?.cancel()
    }

    fun publish(c: Context, key: String) = synchronized(MonitorPlan) {
        check(Vault.monitoring(c) && c.allowedMail())
        val manager = c.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel("mail", "Neue E-Mail", NotificationManager.IMPORTANCE_DEFAULT)
        )
        check(c.allowedMail())
        val prefs = prefs(c)
        val old = AlertRecord.parse(prefs.all[key])
        val next = AlertRecord.issue(old)
        val open = PendingIntent.getActivity(c, 0, intent(c, next), FLAGS)
        try {
            val notice = c.notice("mail", "Neue E-Mail", open).setAutoCancel(true).build()
            check(prefs.edit().putString(key, next.encode()).commit())
            manager.notify(next.tag, ID, notice)
        } catch (error: RuntimeException) {
            open.cancel()
            prefs.edit().putString(key, old?.encode()).apply()
            throw error
        }
        if (old != null) invalidate(c, old)
    }

    fun dismiss(c: Context, ticket: String) = synchronized(MonitorPlan) {
        val key = AlertRecord.lookup(prefs(c).all, ticket) ?: return@synchronized
        clear(c) { it == key }
    }

    fun consume(c: Context, ticket: String, accounts: List<Account>): AlertTarget? = synchronized(MonitorPlan) {
        val key = AlertRecord.lookup(prefs(c).all, ticket) ?: return@synchronized null
        clear(c) { it == key }
        val current = Vault.accounts(c)
        eligibleAlert(key, accounts.filter { it in current }, Vault.monitoring(c), c.allowedMail(),
            { MonitorPlan.paused(c, it) }, { MonitorPlan.folders(c, it) })
    }

    fun clear(c: Context, matches: (String) -> Boolean) = synchronized(MonitorPlan) {
        val prefs = prefs(c)
        val entries = prefs.all.filterKeys(matches)
        if (entries.isEmpty()) return@synchronized
        val edit = prefs.edit()
        entries.keys.forEach { edit.remove(it) }
        edit.apply()
        val manager = c.getSystemService(NotificationManager::class.java)
        for (encoded in entries.values) {
            val record = AlertRecord.parse(encoded) ?: continue
            invalidate(c, record)
            manager.cancel(record.tag, ID)
        }
    }
}
