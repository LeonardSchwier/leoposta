package org.schwier.leoposta

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.attribute.BasicFileAttributes

private fun regularRecord(file: File): Boolean {
    val attributes = try {
        Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
    } catch (_: NoSuchFileException) {
        return false
    } catch (_: SecurityException) {
        throw IOException("Speicherzugriff verweigert.")
    }
    if (!attributes.isRegularFile) throw IOException("Ungültiger Speichereintrag.")
    return true
}

internal fun storedValue(base: File, statusOnly: Boolean = false): Boolean {
    val committed = regularRecord(base)
    val backup = regularRecord(File(base.path + ".bak"))
    val staged = regularRecord(File(base.path + ".new"))
    if (statusOnly && (backup || staged)) throw IOException("Speicherstand unklar.")
    return committed || backup
}
