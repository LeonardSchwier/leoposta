package org.schwier.leoposta

import com.sun.mail.imap.IMAPStore
import java.util.concurrent.CancellationException
import javax.mail.Flags
import javax.mail.Folder
import javax.mail.MessageRemovedException
import org.schwier.leoposta.Mail.lookup

internal enum class InboxChange(val title: String) {
    Read("Als gelesen markieren"),
    Unread("Als ungelesen markieren"),
    Star("Mit Stern markieren"),
    Unstar("Stern entfernen"),
    Move("Verschieben"),
    Archive("Archivieren")
}

internal class InboxBatch(
    val confirmed: Map<Long, Long?>, val failed: Int, val skipped: Int, val destination: String?,
    val queued: Set<Long> = emptySet()
) {
    val applied get() = confirmed.keys + queued
    fun undoKeys() = confirmed.values.filterNotNull()
    val withoutUndo get() = confirmed.size - undoKeys().size

    fun description(): String = buildString {
        append("${confirmed.size} bestätigt")
        if (queued.isNotEmpty()) append(" · ${queued.size} lokal gespeichert, Abgleich ausstehend")
        if (failed > 0) append(" · $failed fehlgeschlagen oder unklar")
        if (skipped > 0) append(" · $skipped nicht versucht")
        if (destination != null && withoutUndo > 0) {
            append(" · $withoutUndo ohne Zielkennung, bitte Zielordner prüfen.")
        }
    }
}

internal fun inboxBatch(keys: List<Long>, destination: String? = null, change: (Long) -> Long?): InboxBatch {
    val confirmed = mutableMapOf<Long, Long?>()
    var failed = 0
    val unique = keys.distinct()
    for (uid in unique) {
        try {
            confirmed[uid] = change(uid)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: MessageRemovedException) {
            failed++
        } catch (_: IllegalArgumentException) {
            failed++
        } catch (_: Exception) {
            failed++
            break
        }
    }
    return InboxBatch(confirmed, failed, unique.size - confirmed.size - failed, destination)
}

internal fun applyInboxChanges(rows: List<Letter>, confirmed: Set<Long>, change: InboxChange): List<Letter> =
    rows.mapNotNull { row ->
        if (row.uid !in confirmed) row else when (change) {
            InboxChange.Read, InboxChange.Unread -> row.copy(read = change == InboxChange.Read)
            InboxChange.Star, InboxChange.Unstar -> row.copy(starred = change == InboxChange.Star)
            InboxChange.Move, InboxChange.Archive -> null
        }
    }

internal object InboxActions {
    fun run(a: Account, source: String, keys: List<Long>, change: InboxChange, target: String?): InboxBatch {
        val destination = when (change) {
            InboxChange.Archive -> Mailboxes.special(a, "Archive")
            InboxChange.Move -> requireNotNull(target)
            else -> null
        }
        require(destination != source)
        var completed: InboxBatch? = null
        try {
            Mail.opened(a, source, Folder.READ_WRITE) { box ->
                val store = box.store as IMAPStore
                val folder = destination?.let {
                    check(store.hasCapability("MOVE") && store.hasCapability("UIDPLUS"))
                    store.getFolder(it).also { targetFolder -> check(targetFolder.exists()) }
                }
                completed = inboxBatch(keys, destination) { uid ->
                    val message = box.lookup(uid)
                    when (change) {
                        InboxChange.Read, InboxChange.Unread ->
                            message.setFlag(Flags.Flag.SEEN, change == InboxChange.Read)
                        InboxChange.Star, InboxChange.Unstar ->
                            message.setFlag(Flags.Flag.FLAGGED, change == InboxChange.Star)
                        InboxChange.Move, InboxChange.Archive -> {
                            val mapping = box.moveUIDMessages(arrayOf(message), requireNotNull(folder))?.singleOrNull()
                            return@inboxBatch mapping?.takeIf {
                                it.uidvalidity in 1..0xffffffffL && it.uid in 1..0xffffffffL
                            }?.let { Mail.identity(it.uidvalidity, it.uid) }
                        }
                    }
                    uid
                }
            }
        } catch (error: Exception) {
            if (completed == null) throw error
        }
        return checkNotNull(completed)
    }
}
