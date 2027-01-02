package org.schwier.leoposta

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardCopyOption.ATOMIC_MOVE
import java.nio.file.StandardCopyOption.REPLACE_EXISTING
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.SecretKey
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal class BodyUnavailable : Exception()

internal class MailCopyReview(val index: MailCopyIndex?, val cleaned: Boolean, val waiting: Deferred<Unit>?)

internal class MailCopyListing(val generation: String, val letters: List<Letter>)

internal class MailCopyStore(
    root: File,
    account: Account,
    private val keyFor: () -> SecretKey?,
    private val requireOpen: () -> Unit = {},
    free: (File) -> Long = { it.usableSpace },
    private val clearCache: () -> Unit = {},
    private val accountLock: Any = Any()
) {
    companion object {
        private val locks = Array(32) { Any() }
        private val writers = ConcurrentHashMap<File, CompletableDeferred<Unit>>()
        private val owned = Regex("[0-9a-f]{32}(?:[.]next)?")
    }

    private val records = MailCopyRecords(root, account, requireOpen, free)
    private val directory = records.directory
    private val lock = locks[directory.hashCode() and (locks.size - 1)]

    private fun key(): SecretKey {
        requireOpen()
        return checkNotNull(keyFor())
    }

    private fun <T> read(action: (SecretKey, MailCopyIndex) -> T): T? = synchronized(lock) {
        val key = key()
        val index = records.index(key) ?: return@synchronized null
        action(key, index).also { requireOpen() }
    }

    fun index(): MailCopyIndex? = read { _, index -> index }
    fun folders(): List<String>? = read { _, index -> index.scope.folders }

    private fun rows(files: MailCopyRecords.Generation, folder: MailCopyFolder): List<MailCopyRow> {
        val data = files.get(folder.name, null)
        return try {
            MailCopyCodec.decodeRows(data, folder)
        } finally {
            data.fill(0)
        }
    }

    fun listing(folder: String): MailCopyListing? = read { key, index ->
        val entry = index.folders.singleOrNull { it.name == folder }
        val letters = if (entry == null) emptyList() else
            rows(records.Generation(key, index.generation), entry).map { it.letter }
        MailCopyListing(index.generation, letters)
    }

    fun list(folder: String): List<Letter>? = listing(folder)?.letters

    fun flagGeneration(): String? {
        if (Files.notExists(records.current.toPath(), NOFOLLOW_LINKS)) return null
        return try {
            index()?.generation
        } catch (e: java.util.concurrent.CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
    }

    fun message(folder: String, uid: Long): ByteArray? = read { key, index ->
        val entry = index.folders.singleOrNull { it.name == folder } ?: throw BodyUnavailable()
        val files = records.Generation(key, index.generation)
        val length = rows(files, entry).singleOrNull { it.letter.uid == uid }?.bytes ?: throw BodyUnavailable()
        files.get(folder, uid).also { if (it.size != length) throw IOException() }
    }

    fun <T> legacy(key: SecretKey, action: () -> T): T? = synchronized(lock) {
        if (key != key() || !Files.notExists(records.current.toPath(), NOFOLLOW_LINKS)) null else action()
    }

    private fun retire(file: File) {
        if (Files.isDirectory(file.toPath(), NOFOLLOW_LINKS)) {
            Files.newDirectoryStream(file.toPath()).use { children ->
                for (child in children) Files.deleteIfExists(child)
            }
        }
        Files.deleteIfExists(file.toPath())
    }

    private fun prune(keep: String?) {
        if (Files.notExists(directory.toPath(), NOFOLLOW_LINKS)) return
        check(Files.isDirectory(directory.toPath(), NOFOLLOW_LINKS))
        Files.newDirectoryStream(directory.toPath()).use { entries ->
            for (path in entries) {
                val file = path.toFile()
                if (file.name != keep && owned.matches(file.name)) retire(file)
            }
        }
    }

    private fun retireOld(keep: String?): Boolean = try {
        if (keep != null) clearCache()
        prune(keep)
        true
    } catch (_: Exception) {
        false
    }

    fun review(): MailCopyReview = synchronized(lock) {
        val current = records.index(key())
        val pending = writers[directory]
        MailCopyReview(current, pending != null || retireOld(current?.generation), pending)
    }

    fun cleanup() = review().cleaned

    private fun claim(expected: String?, generation: String, pending: CompletableDeferred<Unit>): SecretKey = synchronized(lock) {
        check(!writers.containsKey(directory))
        val key = key()
        val old = records.index(key)
        check(old?.generation == expected)
        if (!directory.mkdir()) check(Files.isDirectory(directory.toPath(), NOFOLLOW_LINKS))
        prune(expected)
        check(records.Generation(key, generation).folder.mkdir())
        writers[directory] = pending
        key
    }

    suspend fun replace(
        expected: String?,
        selection: MailCopyScope,
        started: Long,
        transfer: suspend (MailCopySink) -> List<MailCopyFolder>
    ): MailCopyIndex {
        val job = currentCoroutineContext()
        job.ensureActive()
        val generation = UUID.randomUUID().toString().replace("-", "")
        val pending = CompletableDeferred<Unit>()
        val key = claim(expected, generation, pending)
        val files = records.Generation(key, generation)
        val sink = MailCopyStage(files, selection)
        var published = false
        var attempted = false
        try {
            val index = MailCopyIndex(generation, selection.months, started, transfer(sink))
            job.ensureActive()
            requireOpen()
            sink.finish(index.folders)
            records.prepare(key, files.pending, index)
            synchronized(lock) {
                check(writers[directory] === pending)
                synchronized(accountLock) {
                    check(key == key())
                    check(records.index(key)?.generation == expected)
                    requireOpen()
                    job.ensureActive()
                    attempted = true
                    Files.move(files.pending.toPath(), records.current.toPath(), ATOMIC_MOVE, REPLACE_EXISTING)
                    published = true
                }
                retireOld(generation)
            }
            return index
        } finally {
            sink.close()
            synchronized(lock) {
                try {
                    if (!published) {
                        Files.deleteIfExists(files.pending.toPath())
                        if (!attempted || records.index(key)?.generation != generation) retire(files.folder)
                    }
                } finally {
                    writers.remove(directory, pending)
                    pending.complete(Unit)
                }
            }
        }
    }

    private fun clear(verify: (SecretKey) -> Unit) = synchronized(lock) {
        check(!writers.containsKey(directory))
        val key = key()
        verify(key)
        clearCache()
        synchronized(accountLock) {
            check(key == key())
            verify(key)
            requireOpen()
            Files.delete(records.current.toPath())
        }
        retireOld(null)
    }

    fun remove(expected: String) = clear { key ->
        check(records.index(key)?.generation == expected)
    }

    fun discard(damage: MailCopyDamage) = clear { key ->
        val current = try {
            records.index(key)
            error("Copy changed")
        } catch (issue: MailCopyDamage) {
            issue
        }
        check(damage.matches(current))
    }

    fun eraseAccount() = synchronized(lock) {
        synchronized(accountLock) {
            check(keyFor() == null)
            writers.remove(directory)
            if (Files.isDirectory(directory.toPath(), NOFOLLOW_LINKS)) {
                Files.deleteIfExists(records.current.toPath())
                prune(null)
                Files.deleteIfExists(directory.toPath())
            }
            clearCache()
        }
    }
}
