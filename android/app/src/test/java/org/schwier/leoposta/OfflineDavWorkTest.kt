package org.schwier.leoposta

import java.util.concurrent.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class OfflineDavWorkTest {
    private val account = Account("reader@example.test", "fixture", "imap.example.test", "smtp.example.test")
    private val login = DavLogin("https://dav.example.test/books/a/", "reader", "fixture")
    private val contact = DavKind.Contact

    @Test fun anUploadSurvivesLockWithoutBlockingAnotherCollection() = runBlocking {
        val work = OfflineDavWork()
        val previous = work.Owner(account, contact, login)
        val current = work.Owner(account, contact, login.copy(password = "updated"))
        val task = work.Owner(account, DavKind.Task, login)
        val release = CompletableDeferred<Unit>()
        val pending = launch(start = CoroutineStart.UNDISPATCHED) {
            previous.submit(OfflineCommand.Upload) { release.await() }
        }
        try {
            assertTrue(current.uploading)
            current.submit(OfflineCommand.Edit) { fail() }
            val others = listOf(
                task, work.Owner(account.copy(email = "other@example.test"), contact, login),
                work.Owner(account.copy(imapPort = 999), contact, login),
                work.Owner(account, contact, login.copy(user = "other")),
                work.Owner(account, contact, login.copy(url = "https://dav.example.test/books/b/"))
            )
            for (other in others) {
                val calls = mutableListOf<OfflineCommand>()
                assertFalse(other.uploading)
                other.submit(OfflineCommand.Edit) { calls.add(OfflineCommand.Edit) }
                other.submit(OfflineCommand.Upload) {
                    assertTrue(other.uploading)
                    assertTrue(current.uploading)
                    calls.add(OfflineCommand.Upload)
                }
                assertEquals(listOf(OfflineCommand.Edit, OfflineCommand.Upload), calls)
                assertFalse(other.uploading)
                assertTrue(current.uploading)
            }
        } finally {
            release.complete(Unit)
            pending.join()
        }
        assertFalse(current.uploading)
        assertFalse(previous.uploading)
    }

    @Test fun anInterruptedLoginCheckCannotKeepTheNextUnlockFromReadingTheCopy() = runBlocking {
        val work = OfflineDavWork()
        val previous = work.Owner(account, contact, login)
        val next = work.Owner(account, contact, login)
        val release = CompletableDeferred<Unit>()
        val pending = launch(start = CoroutineStart.UNDISPATCHED) {
            previous.submit(OfflineCommand.Password) { release.await() }
        }
        try {
            assertTrue(previous.running)
            var opened = false
            next.submit(OfflineCommand.Open) { opened = true }
            assertTrue(opened)
            assertFalse(next.running)
            assertFalse(next.uploading)
            previous.submit(OfflineCommand.Edit) { fail() }
        } finally {
            release.complete(Unit)
            pending.join()
        }
        assertFalse(previous.running)
    }

    @Test fun aSecondUnlockCanReadButCannotRaceAnUnconfirmedWrite() = runBlocking {
        val work = OfflineDavWork()
        val previous = work.Owner(account, contact, login)
        val next = work.Owner(account, contact, login)
        val release = CompletableDeferred<Unit>()
        val pending = launch(start = CoroutineStart.UNDISPATCHED) {
            previous.submit(OfflineCommand.Upload) {
                release.await()
                throw CancellationException()
            }
        }
        try {
            assertTrue(next.uploading)
            var opened = false
            for (command in OfflineCommand.entries) {
                next.submit(command) {
                    assertEquals(OfflineCommand.Open, command)
                    opened = true
                }
            }
            assertTrue(opened)
            assertTrue(next.uploading)
            assertTrue(previous.running)
        } finally {
            release.complete(Unit)
            pending.join()
        }
        assertFalse(next.uploading)
        var refreshed = false
        next.submit(OfflineCommand.Download) { refreshed = true }
        assertTrue(refreshed)
        assertFalse(next.running)
    }
}
