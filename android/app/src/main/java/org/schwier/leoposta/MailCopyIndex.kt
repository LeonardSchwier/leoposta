package org.schwier.leoposta

import java.time.LocalDate
import java.util.Collections

private const val maxUid = 4294967295L

internal fun validMailCopyPath(path: String): Boolean =
    path.length in 1..500 && path.none { it.isISOControl() } && path.toByteArray().toString(Charsets.UTF_8) == path

internal class MailCopyScope(val months: Int, folders: List<String>) {
    val folders: List<String>

    init {
        require(months in setOf(0, 3, 12))
        val selected = linkedSetOf("INBOX")
        for (path in folders) {
            require(validMailCopyPath(path))
            if (!path.equals("INBOX", true)) selected.add(path)
            require(selected.size <= 100)
        }
        this.folders = Collections.unmodifiableList(selected.toList())
    }

    fun since(today: LocalDate): LocalDate? = if (months == 0) null else today.minusMonths(months.toLong())
}

internal class MailCopyFolder(
    val name: String,
    val validity: Long,
    val listed: Int,
    val available: Int,
    val bytes: Long,
    val truncated: Boolean
) {
    init {
        require(validMailCopyPath(name) && validity in 1..maxUid)
        require(listed in 0..5000 && available in 0..listed)
        require(bytes in 0..MailCopyCodec.ROWS_LIMIT.toLong() + 5001L * (2097152 + 4096))
    }
}

internal class MailCopyIndex(
    val generation: String,
    val months: Int,
    val created: Long,
    folders: List<MailCopyFolder>
) {
    val folders: List<MailCopyFolder>
    val scope: MailCopyScope

    init {
        require(generation.length == 32 && generation.all { it in '0'..'9' || it in 'a'..'f' })
        require(created >= 0 && folders.size in 1..100)
        this.folders = Collections.unmodifiableList(folders.toList())
        val names = this.folders.map { it.name }
        scope = MailCopyScope(months, names)
        require(names == scope.folders)
    }
}

internal class MailCopyRow(val letter: Letter, val bytes: Int?) {
    val validity = letter.uid ushr 32
    val uid = letter.uid and maxUid

    init {
        require(validity > 0 && uid > 0)
        require(bytes == null || bytes in 0..2097152)
    }
}
