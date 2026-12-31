package org.schwier.leoposta

import java.io.File
import java.io.IOException
import java.nio.file.Files
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AccountStorageTest {
    @get:Rule val directory = TemporaryFolder()

    private fun file(suffix: String = "") = File(directory.root, "record$suffix")

    @Test fun ordinaryAndMissingRecordsAgreeInBothModes() {
        val base = file()
        for (status in listOf(false, true)) assertFalse(storedValue(base, status))
        base.writeText("complete")
        for (status in listOf(false, true)) assertTrue(storedValue(base, status))
        assertEquals("complete", base.readText())
    }

    @Test fun backupRemainsRecoverableWithOrWithoutPartialBase() {
        val backup = file(".bak")
        backup.writeText("previous")
        val base = file()
        assertTrue(storedValue(base))
        assertThrows(IOException::class.java) { storedValue(base, statusOnly = true) }
        assertFalse(base.exists())
        assertEquals("previous", backup.readText())
        base.writeText("partial")
        assertTrue(storedValue(base))
        assertThrows(IOException::class.java) { storedValue(base, statusOnly = true) }
        assertEquals("previous", backup.readText())
        assertEquals("partial", base.readText())
    }

    @Test fun stagedWriteNeverReplacesTheCommittedValueDuringInspection() {
        val staged = file(".new")
        staged.writeText("pending")
        val base = file()
        assertFalse(storedValue(base))
        assertThrows(IOException::class.java) { storedValue(base, statusOnly = true) }
        assertFalse(base.exists())
        base.writeText("original")
        assertTrue(storedValue(base))
        assertThrows(IOException::class.java) { storedValue(base, statusOnly = true) }
        assertEquals("pending", staged.readText())
        assertEquals("original", base.readText())
    }

    @Test fun directoriesAndLinksCannotMasqueradeAsMissingOrValidRecords() {
        val target = directory.newFile("target")
        for (suffix in listOf("", ".bak", ".new")) {
            val path = file(suffix).toPath()
            Files.createDirectory(path)
            for (status in listOf(false, true)) assertThrows(IOException::class.java) { storedValue(file(), status) }
            Files.delete(path)
            for (destination in listOf(target, file(".missing"))) {
                Files.createSymbolicLink(path, destination.toPath())
                for (status in listOf(false, true)) assertThrows(IOException::class.java) { storedValue(file(), status) }
                assertTrue(Files.isSymbolicLink(path))
                Files.delete(path)
            }
        }
        assertThrows(IOException::class.java) { storedValue(File(target, "inside")) }
    }
}
