package org.schwier.leoposta

import java.util.concurrent.CancellationException

internal data class InboxId(val owner: Int, val uid: Long)
internal data class InboxEntry(val id: InboxId, val letter: Letter)

internal class InboxOpen(private val owner: Account, private val uid: Long) {
    fun resolve(account: Account?, folder: String, rows: List<Letter>): Letter? {
        if (account != owner || folder != "INBOX") return null
        return rows.singleOrNull { it.uid == uid }
    }
}

internal fun inboxRows(byOwner: List<List<Letter>>): List<InboxEntry> =
    byOwner.flatMapIndexed { owner, letters ->
        letters.distinctBy { it.uid }.map { InboxEntry(InboxId(owner, it.uid), it) }
    }.sortedWith(
        compareByDescending<InboxEntry> { it.letter.date }
            .thenBy { it.id.owner }
            .thenByDescending { it.id.uid }
    )

internal class InboxReport(
    val confirmed: Set<InboxId>,
    val queued: Set<InboxId>,
    val failed: Set<InboxId>
) {
    val applied: Set<InboxId> get() = confirmed + queued
    fun description(): String = buildString {
        append("${confirmed.size} bestätigt")
        if (queued.isNotEmpty()) append(" · ${queued.size} lokal gespeichert, Abgleich ausstehend")
        if (failed.isNotEmpty()) append(" · ${failed.size} fehlgeschlagen oder unklar")
    }
}

internal fun applyInboxFlags(
    ids: Set<InboxId>,
    change: InboxChange,
    update: (Int, List<Long>, InboxChange) -> InboxBatch
): InboxReport {
    requireFlag(change)
    val confirmed = mutableSetOf<InboxId>()
    val queued = mutableSetOf<InboxId>()
    for ((owner, requested) in ids.groupBy { it.owner }) {
        val batch = try {
            update(owner, requested.map { it.uid }, change)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            continue
        }
        for (id in requested) {
            when (id.uid) {
                in batch.confirmed -> confirmed.add(id)
                in batch.queued -> queued.add(id)
            }
        }
    }
    return InboxReport(confirmed, queued, ids - confirmed - queued)
}

private fun requireFlag(change: InboxChange) {
    when (change) {
        InboxChange.Read, InboxChange.Unread, InboxChange.Star, InboxChange.Unstar -> Unit
        InboxChange.Move, InboxChange.Archive -> throw IllegalArgumentException("Expected a flag change")
    }
}

internal fun updateInboxRows(
    rows: List<InboxEntry>,
    report: InboxReport,
    change: InboxChange
): List<InboxEntry> {
    requireFlag(change)
    val applied = report.applied
    return rows.map { row ->
        if (row.id !in applied) row else when (change) {
            InboxChange.Read, InboxChange.Unread -> row.copy(letter = row.letter.copy(read = change == InboxChange.Read))
            InboxChange.Star, InboxChange.Unstar -> row.copy(letter = row.letter.copy(starred = change == InboxChange.Star))
            InboxChange.Move, InboxChange.Archive -> error("Expected a flag change")
        }
    }
}
