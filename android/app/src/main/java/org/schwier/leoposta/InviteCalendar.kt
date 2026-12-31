package org.schwier.leoposta

import java.time.Instant
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.OkHttpClient
import okhttp3.RequestBody.Companion.toRequestBody

internal enum class MailChange(val label: String) {
    Add("In Kalender eintragen"), Update("Kalendereintrag aktualisieren"), Remove("Aus Kalender entfernen"),
    Current("Bereits im Kalender"), Protected("Vorhandener Eintrag bleibt unverändert"), Absent("Nicht im Kalender");

    val writes get() = this == Add || this == Update || this == Remove
}

internal class MailCalendarPlan(
    val owner: InviteCalendar, val item: MailEvent, val change: MailChange, val original: DavResource?
) {
    val before get() = original?.document
    val confirmed = AtomicBoolean()
}

internal class InviteCalendar(
    private val login: DavLogin, private val read: () -> List<DavResource>, private val send: (Request) -> Unit
) {
    companion object {
        @JvmOverloads fun open(login: DavLogin, http: () -> OkHttpClient.Builder = { OkHttpClient.Builder() }) =
            InviteCalendar(login, { Dav.fetch(login, DavKind.Event, http()) }) {
                Dav.execute(login, it.newBuilder(), http())
            }
    }

    fun preview(item: MailEvent, remove: Boolean, checkActive: () -> Unit): MailCalendarPlan {
        require(if (remove) item.replaceable else !item.cancelled)
        val target = Dav.child(login.url, item.file)
        checkActive()
        val rows = read()
        checkActive()
        val calendars = DavFileCodec.eventSnapshot(rows.map { it.document.raw })
        val matches = rows.indices.filter { index ->
            val same = calendarEntries(calendars[index]).any { requireNotNull(it.uid()) == item.id }
            val path = Dav.child(login.url, rows[index].href)
            same || path == target
        }
        val index = matches.singleOrNull()
        val original = index?.let { rows[it] }
        val change = when {
            matches.isEmpty() -> if (remove) MailChange.Absent else MailChange.Add
            index == null || original == null -> MailChange.Protected
            Dav.child(login.url, original.href) != target -> MailChange.Protected
            runCatching { Dav.strong(original.etag) }.isFailure -> MailChange.Protected
            else -> item.compare(calendars[index], remove)
        }
        return MailCalendarPlan(this, item, change, original)
    }

    fun commit(plan: MailCalendarPlan, now: Instant, checkActive: () -> Unit) {
        check(plan.owner === this && plan.change.writes && plan.confirmed.compareAndSet(false, true))
        val remove = plan.change == MailChange.Remove
        val current = preview(plan.item, remove, checkActive)
        val old = plan.original
        if (plan.change != current.change || old?.etag != current.original?.etag ||
            old?.document?.raw != current.original?.document?.raw) throw DavConflict()
        val request = Request.Builder().url(Dav.child(login.url, plan.item.file))
        if (old == null) request.header("If-None-Match", "*") else request.header("If-Match", Dav.strong(old.etag))
        if (remove) request.delete() else {
            val body = plan.item.wire(now).toRequestBody("text/calendar; charset=utf-8".toMediaType())
            require(body.contentLength() in 1..65536)
            request.put(body)
        }
        checkActive()
        send(with(Dav) { request.build().singleWrite() })
    }
}
