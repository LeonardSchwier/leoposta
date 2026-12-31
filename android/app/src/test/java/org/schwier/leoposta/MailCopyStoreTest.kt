package org.schwier.leoposta

import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.CancellationException
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Test

class MailCopyStoreTest {
    private val root = Files.createTempDirectory("mail-copy").toFile()
    private val account = Account("reader@example.test", "pass", "imap.example.test", "smtp.example.test")
    private val scope = MailCopyScope(3, listOf("INBOX", "Personal"))
    private val key: SecretKey = SecretKeySpec(ByteArray(32) { it.toByte() }, "AES")
    private var current: SecretKey? = key
    private var active = true
    private var free = 1L shl 30
    private var cleared = 0
    private fun store(owner: Account = account) = MailCopyStore(root, owner, { current },
        { if (!active) throw CancellationException() }, { free }, { cleared++ })
    private val id = Mail.identity(11, 6)
    private val older = Mail.identity(11, 5)
    private val raw = "private meeting".toByteArray()

    @After fun cleanup() { root.deleteRecursively() }

    private fun write(sink: MailCopySink, name: String, data: ByteArray = raw): MailCopyFolder {
        val bodies = sink.body(name, id, data)
        val rows = listOf(
            MailCopyRow(Letter(id, "Person", "Sealed subject", 10, false, false), data.size),
            MailCopyRow(Letter(older, "Person", "Long attachment", 9, false, true), null)
        )
        val list = sink.rows(name, MailCopyCodec.encodeRows(rows))
        return MailCopyFolder(name, 11, 2, 1, bodies + list, false)
    }

    private fun create(target: MailCopyStore, expected: String? = null, next: MailCopyScope = scope) = runBlocking {
        target.replace(expected, next, 1700000000000L) { sink -> next.folders.map { write(sink, it) } }
    }

    @Test fun aListingKeepsItsOwnGenerationAcrossAnInterruptedAndCompletedReplacement() {
        val a = store()
        val old = create(a)
        val listing = requireNotNull(a.listing("INBOX"))
        assertEquals(old.generation, listing.generation)
        assertEquals(listOf(id, older), listing.letters.map { it.uid })
        assertTrue(a.listing("Other")!!.letters.isEmpty())
        assertThrows(IOException::class.java) {
            runBlocking { a.replace(old.generation, scope, 1) { throw IOException() } }
        }
        assertEquals(old.generation, store().listing("INBOX")!!.generation)
        val recent = create(a, old.generation)
        assertNotEquals(listing.generation, recent.generation)
        assertEquals(recent.generation, store().listing("INBOX")!!.generation)
        assertEquals(old.generation, listing.generation)
    }

    @Test fun replacementSurvivesReopeningAndRetiresOnlyThePreviousGeneration() {
        val first = create(store())
        val again = store()
        val saved = requireNotNull(again.index())
        assertEquals(first.generation, saved.generation)
        assertEquals(3, saved.months)
        assertEquals(scope.folders, again.folders())
        assertEquals(listOf(id, older), again.list("Personal")!!.map { it.uid })
        assertArrayEquals(raw, again.message("INBOX", id))
        assertThrows(BodyUnavailable::class.java) { again.message("INBOX", older) }
        assertThrows(BodyUnavailable::class.java) { again.message("INBOX", Mail.identity(12, 6)) }
        assertNull(store(account.copy(imapPort = 999)).index())
        assertNull(store(account.copy(imapTls = false)).index())
        assertEquals(1, cleared)
        val files = root.walkTopDown().filter { it.isFile }.toList()
        assertEquals(5, files.size)
        assertTrue(files.all { f ->
            val text = f.name + f.readBytes().decodeToString()
            listOf(account.email, "Personal", "INBOX", "Sealed subject", "private meeting").none { it in text }
        })
        val second = create(again, saved.generation, MailCopyScope(12, emptyList()))
        assertNotEquals(first.generation, second.generation)
        assertTrue(root.walkTopDown().none { it.name == first.generation })
        assertEquals(emptyList<Letter>(), again.list("Personal"))
        assertThrows(BodyUnavailable::class.java) { again.message("Personal", id) }
        assertThrows(IllegalStateException::class.java) { again.remove(first.generation) }
        assertThrows(IllegalStateException::class.java) { create(again, first.generation) }
        assertArrayEquals(raw, again.message("INBOX", id))
        again.remove(second.generation)
        assertNull(again.index())
        assertTrue(root.walkTopDown().none { it.isFile })
        assertEquals(3, cleared)
    }

    @Test fun interruptedAndCompetingWritersNeverExposeTheStagingArea() {
        val first = create(store())
        for (case in 0..4) {
            active = true
            current = key
            free = 1L shl 30
            val change = assertThrows(Exception::class.java) {
                runBlocking {
                    store().replace(first.generation, scope, 1L) { sink ->
                        assertThrows(IllegalStateException::class.java) { create(store(), first.generation) }
                        assertThrows(IllegalStateException::class.java) { store().remove(first.generation) }
                        if (case == 0) free = 1024
                        val records = scope.folders.map { write(sink, it, "Changed".toByteArray()) }
                        assertArrayEquals(raw, store().message("INBOX", id))
                        when (case) {
                            1 -> throw IOException()
                            2 -> active = false
                            3 -> current = SecretKeySpec(ByteArray(32), "AES")
                            4 -> return@replace records.dropLast(1)
                        }
                        records
                    }
                }
            }
            if (case == 2) assertTrue(change is CancellationException)
            current = key
            active = true
            assertEquals(first.generation, store().index()!!.generation)
            assertArrayEquals(raw, store().message("INBOX", id))
            assertEquals(5, root.walkTopDown().count { it.isFile })
            assertEquals(1, cleared)
        }
    }

    @Test fun sealedBodiesBindTheFolderAndGenerationAndTamperedIndicesNeedExplicitReview() {
        val first = create(store())
        fun bodies() = root.walkTopDown().filter { it.isFile && it.length() == 28L + raw.size }.toList()
        val copies = bodies()
        assertEquals(2, copies.size)
        assertFalse(copies[0].readBytes().contentEquals(copies[1].readBytes()))
        val old = copies[0].readBytes()
        copies[0].writeBytes(copies[1].readBytes())
        assertEquals(1, scope.folders.count { runCatching { store().message(it, id) }.isFailure })
        val second = create(store(), first.generation)
        bodies().forEach { it.writeBytes(old) }
        for (folder in scope.folders) assertThrows(Exception::class.java) { store().message(folder, id) }
        val index = root.walkTopDown().single { it.isFile && it.name == "current" }
        val saved = index.readBytes()
        index.writeBytes(saved.copyOf(8))
        val damaged = assertThrows(MailCopyDamage::class.java) { store().index() }
        assertThrows(MailCopyDamage::class.java) { create(store(), second.generation) }
        index.writeBytes(saved)
        assertThrows(IllegalStateException::class.java) { store().discard(damaged) }
        assertEquals(second.generation, store().index()!!.generation)
        index.writeBytes(saved.copyOfRange(1, saved.size))
        assertThrows(IllegalStateException::class.java) { store().discard(damaged) }
        val newer = assertThrows(MailCopyDamage::class.java) { store().index() }
        store().discard(newer)
        assertNull(store().index())
        assertTrue(root.walkTopDown().none { it.isFile })
    }

    @Test fun cancellingTheJobAfterTheLastWriteLeavesTheFormerCopyCurrent() {
        val first = create(store())
        assertThrows(CancellationException::class.java) {
            runBlocking {
                store().replace(first.generation, scope, 1L) { sink ->
                    val all = scope.folders.map { write(sink, it) }
                    coroutineContext[kotlinx.coroutines.Job]!!.cancel()
                    all
                }
            }
        }
        assertEquals(first.generation, store().index()!!.generation)
        assertArrayEquals(raw, store().message("INBOX", id))
    }

    @Test fun aFailedCleanupDoesNotMisreportACompleteReplacement() {
        val old = create(store())
        val failing = MailCopyStore(root, account, { current }, clearCache = { throw IOException() })
        val next = create(failing, old.generation, MailCopyScope(12, emptyList()))
        assertNotEquals(old.generation, next.generation)
        assertEquals(next.generation, store().index()!!.generation)
        assertFalse(failing.cleanup())
        assertTrue(store().cleanup())
        assertEquals(listOf("INBOX"), store().folders())
        assertArrayEquals(raw, store().message("INBOX", id))
    }

    @Test fun localClearingSurvivesAnInterruptedRetirement() {
        val first = create(store())
        val folder = root.walkTopDown().single { it.name == first.generation }
        val nested = folder.resolve("blocked").resolve("file")
        nested.parentFile!!.mkdir()
        nested.writeBytes(byteArrayOf(1))
        assertFalse(store().remove(first.generation))
        assertNull(store().index())
        assertTrue(nested.exists())
        assertFalse(store().cleanup())
        assertTrue(nested.delete())
        assertTrue(store().cleanup())
        create(store())
        assertFalse(folder.exists())
    }

    @Test fun detachedAccountsInvalidateActiveWritersAndPreserveUnrelatedCopies() {
        val first = create(store())
        val neighbour = store(account.copy(imapPort = 999))
        val keep = create(neighbour)
        assertThrows(IllegalStateException::class.java) { store().eraseAccount() }
        assertThrows(Exception::class.java) {
            runBlocking {
                store().replace(first.generation, scope, 1L) { sink ->
                    val all = scope.folders.map { write(sink, it) }
                    current = null
                    store().eraseAccount()
                    current = SecretKeySpec(ByteArray(32), "AES")
                    all
                }
            }
        }
        assertNull(store().index())
        assertEquals(5, root.walkTopDown().count { it.isFile })
        current = key
        assertEquals(keep.generation, neighbour.index()?.generation)
        assertArrayEquals(raw, neighbour.message("INBOX", id))
    }

    @Test fun cleanupNeverFollowsALinkAndUncommittedMailNeverReplacesLegacyData() {
        val a = store()
        val previous = a.legacy(key) { "safe" }
        assertEquals("safe", previous)
        val index = create(a)
        assertNull(a.legacy(key) { error("Live cache must stay retired") })
        val folder = root.walkTopDown().single { it.name == index.generation }
        val other = Files.createDirectory(root.resolve("unrelated").toPath())
        val sentinel = Files.createFile(other.resolve("sentinel"))
        Files.createSymbolicLink(folder.toPath().resolve("nested"), other)
        val orphan = folder.parentFile!!.toPath().resolve("0123456789abcdef0123456789abcdef")
        Files.createSymbolicLink(orphan, other)
        assertTrue(a.cleanup())
        assertFalse(Files.exists(orphan))
        assertTrue(Files.exists(sentinel))
        assertTrue(a.remove(index.generation))
        assertTrue(Files.exists(sentinel))
        assertEquals("fresh", a.legacy(key) { "fresh" })
        current = SecretKeySpec(ByteArray(32), "AES")
        assertNull(a.legacy(key) { error("Obsolete writer") })
    }

    @Test fun anOversizedIndexRequiresReviewOfExactlyThoseBytes() {
        val old = create(store())
        val file = root.walkTopDown().single { it.name == "current" }
        val raw = file.readBytes()
        file.writeBytes(ByteArray(MailCopyCodec.INDEX_LIMIT + 29))
        val issue = assertThrows(MailCopyDamage::class.java) { store().index() }
        file.appendBytes(byteArrayOf(1))
        assertThrows(IllegalStateException::class.java) { store().discard(issue) }
        file.writeBytes(raw)
        assertEquals(old.generation, store().index()!!.generation)
        assertThrows(IllegalStateException::class.java) { store().discard(issue) }
    }

    @Test fun reopeningACopyWhileAnotherTransferIsStoppingDoesNotRetireItsStagingFolder() {
        val first = create(store())
        val same = store()
        runBlocking {
            store().replace(first.generation, scope, 1L) { sink ->
                val rows = scope.folders.map { write(sink, it) }
                assertEquals(first.generation, same.index()?.generation)
                assertTrue(same.cleanup())
                assertEquals(first.generation, same.index()?.generation)
                rows
            }
        }
        assertNotEquals(first.generation, same.index()?.generation)
    }

    @Test fun anInterruptedTransferAllowsReopeningTheSavedSelectionAndNotifiesItsReplacement() {
        val first = create(store())
        val same = store()
        var pending: kotlinx.coroutines.Deferred<Unit>? = null
        runBlocking {
            store().replace(first.generation, scope, 1L) { sink ->
                val state = same.review()
                assertEquals(first.generation, state.index?.generation)
                assertEquals(scope.folders, state.index?.scope?.folders)
                pending = state.waiting
                assertFalse(checkNotNull(pending).isCompleted)
                scope.folders.map { write(sink, it) }
            }
        }
        assertTrue(checkNotNull(pending).isCompleted)
        assertNull(same.review().waiting)
        assertNotEquals(first.generation, same.index()?.generation)
    }

    @Test fun aWriterCannotPublishMissingBodiesOrClaimMoreStorageThanWasWritten() {
        for (case in 0..2) {
            assertThrows(Exception::class.java) {
                runBlocking {
                    store().replace(null, MailCopyScope(3, emptyList()), 12L) { sink ->
                        val body = if (case == 0) 0 else sink.body("INBOX", id, raw)
                        val rows = listOf(MailCopyRow(Letter(id, "From", "Title", 1, false, false), raw.size))
                        val bytes = sink.rows("INBOX", MailCopyCodec.encodeRows(rows))
                        if (case == 1) sink.body("INBOX", id, raw)
                        listOf(MailCopyFolder("INBOX", 11, 1, 1, bytes + body + if (case == 2) 1 else 0, false))
                    }
                }
            }
            assertNull(store().index())
            assertEquals(0, cleared)
        }
    }
}
