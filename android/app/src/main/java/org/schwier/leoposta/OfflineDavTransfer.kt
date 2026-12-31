package org.schwier.leoposta

internal class OfflineDavTransfer(
    private val book: OfflineDavBook,
    private val checkActive: () -> Unit,
    private val read: () -> List<DavResource>,
    private val put: (DavResource, Map<String, String>) -> Unit,
    private val save: (OfflineDavCopy?, OfflineDavCopy) -> Unit,
    private val now: () -> Long = System::currentTimeMillis
) {
    private fun retrieve(previous: OfflineDavCopy?): OfflineDavCopy {
        checkActive()
        val rows = read()
        checkActive()
        return book.refresh(previous, rows, now())
    }

    private fun commit(previous: OfflineDavCopy?, next: OfflineDavCopy): OfflineDavCopy {
        checkActive()
        save(previous, next)
        checkActive()
        return next
    }

    fun refresh(previous: OfflineDavCopy?) = commit(previous, retrieve(previous))

    fun send(previous: OfflineDavCopy, path: String): OfflineDavCopy {
        val selected = book.checked(previous).changes.singleOrNull { it.path == path }
        require(selected?.mark == OfflineMark.Ready)
        val fresh = retrieve(previous)
        val target = fresh.changes.singleOrNull { it.path == path }
        if (target == null || target.mark != OfflineMark.Ready) return commit(previous, fresh)
        val row = fresh.resources.single { it.href == path }
        check(row.etag == selected.etag && row.document.field("UID") == selected.uid)
        val fields = book.fields(target)
        val pending = commit(previous, book.verifying(fresh, path))
        try {
            checkActive()
            put(row, fields)
        } catch (_: DavConflict) {
            return refresh(pending)
        }
        return refresh(pending)
    }
}
