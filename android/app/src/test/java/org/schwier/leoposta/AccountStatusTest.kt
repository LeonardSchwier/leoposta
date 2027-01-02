package org.schwier.leoposta

import java.io.File
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException
import javax.mail.AuthenticationFailedException
import javax.mail.MessagingException
import javax.net.ssl.SSLHandshakeException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AccountStatusTest {
    private val contract = generateSequence(File(".").absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/account-status.json") }.first { it.isFile }.readText().let(::JSONObject)

    @Test fun independentIncomingOutgoingAndDavChecksRecoverWithoutSending() {
        val checks = contract.getJSONArray("checks")
        val services = listOf(StatusService.Incoming, StatusService.Outgoing, StatusService.Contacts)
        assertEquals(services.size, checks.length())
        for ((i, service) in services.withIndex()) {
            val entry = checks.getJSONObject(i)
            val label = entry.getString("androidLabel")
            assertEquals(label, service.label)
            assertTrue(entry.getBoolean("canRetry"))
            val observed = mutableListOf<StatusService>()
            fun verify(offline: StatusService?) = services.map { current ->
                accountCheck(current, {}) {
                    observed += current
                    if (current == offline) throw MessagingException("private", ConnectException("private"))
                }
            }
            val failed = verify(service)
            assertEquals(services, observed)
            assertTrue(failed[i].startsWith("$label · nicht erreichbar"))
            assertTrue(failed.none { it.contains("private") })
            assertEquals(2, failed.count { it.endsWith("· erreichbar") })
            assertTrue(verify(null).all { it.endsWith("· erreichbar") })
            assertEquals(services + services, observed)
        }
    }

    @Test fun anSmtpGreetingWithoutAuthenticationDoesNotConfirmLogin() {
        for (offered in listOf(emptySet(), setOf("SIZE"), setOf("AUTH"), setOf("AUTH=LOGIN"))) {
            val line = accountCheck(StatusService.Outgoing, {}) { verifySmtpLogin(offered::contains) }
            if (offered.any { it.startsWith("AUTH") }) assertTrue(line.endsWith("· erreichbar"))
            else {
                assertTrue(line.contains("Anmeldung nicht bestätigt"))
                assertFalse(line.contains("erreichbar"))
            }
        }
    }

    @Test fun aLockDuringImapConnectionClosesTheStoreBeforeOpeningTheInbox() {
        var unlocked = true
        var opened = false
        var closed = false
        assertThrows(CancellationException::class.java) {
            connectedStatus({ if (!unlocked) throw CancellationException() }, {
                unlocked = false
                AutoCloseable { closed = true }
            }) { opened = true }
        }
        assertFalse(opened)
        assertTrue(closed)
    }

    @Test fun missingRequiredTlsIsDistinctFromAuthenticationAndServerText() {
        val missing = "STARTTLS is required but host does not support STARTTLS"
        val smtp = accountCheck(StatusService.Outgoing, {}) { throw MessagingException(missing) }
        val imap = accountCheck(StatusService.Incoming, {}) {
            throw MessagingException("private", com.sun.mail.iap.ProtocolException("STARTTLS required but not supported by server"))
        }
        for (result in listOf(smtp, imap)) {
            assertTrue(result, result.contains("STARTTLS fehlt"))
            assertFalse(result.contains("private") || result.contains("host"))
        }
        val remote = accountCheck(StatusService.Incoming, {}) { throw AuthenticationFailedException(missing) }
        assertTrue(remote.contains("Anmeldung abgelehnt"))
        val similar = accountCheck(StatusService.Outgoing, {}) { throw MessagingException("$missing: private") }
        assertFalse(similar.contains("STARTTLS fehlt") || similar.contains("private"))
    }

    @Test fun diagnosesUseOnlyFixedMessagesAndRetainTheCause() {
        fun result(reason: Exception) = accountCheck(StatusService.Outgoing, {}) { throw reason }
        val errors = listOf(
            result(AuthenticationFailedException("sensitive")) to "Anmeldung abgelehnt",
            result(MessagingException("sensitive", SSLHandshakeException("sensitive"))) to "TLS",
            result(SocketTimeoutException("sensitive")) to "nicht erreichbar",
            result(DavAccessDenied(false)) to "Zugriff verweigert",
            result(DavAccessDenied(true)) to "Anmeldung abgelehnt",
            result(IllegalStateException("sensitive")) to "Prüfung fehlgeschlagen"
        )
        for ((message, kind) in errors) {
            assertFalse(message.contains("sensitive"))
            assertTrue(message, message.contains(kind))
        }
    }

    @Test fun cancellationPreventsTheNextCallAndSuppressesCompletedObservations() {
        var calls = 0
        fun verify(active: () -> Unit, failure: Exception? = null) =
            accountCheck(StatusService.Incoming, active) { calls++; failure?.let { throw it } }
        assertThrows(CancellationException::class.java) { verify({ throw CancellationException() }) }
        assertEquals(0, calls)
        for (error in listOf(null, ConnectException())) {
            var active = true
            assertThrows(CancellationException::class.java) {
                verify({ if (!active) throw CancellationException(); active = false }, error)
            }
        }
        assertEquals(2, calls)
        assertThrows(CancellationException::class.java) { verify({}, CancellationException()) }
        assertThrows(CancellationException::class.java) { verify({}, MessagingException("closed", CancellationException())) }
    }

    @Test fun partialSavedMailAndQueuedFlagsStaySeparateFromTheLiveConnection() {
        val mail = contract.getJSONObject("mail")
        val copy = MailCopyIndex("abcd".repeat(8), 3, 10L, listOf(MailCopyFolder(
            "INBOX", 5L, mail.getInt("listed"), mail.getInt("available"), 500L, true
        )))
        assertTrue(mailStatus(copy).contains("1 von 2"))
        assertTrue(mailStatus(copy).contains("5.000"))
        assertTrue(mailStatus(null).contains("keine manuelle Kopie"))
        val state = FlagState()
        state.add("INBOX", listOf(Mail.identity(10, 4)), InboxChange.Star)
        state.add("Private", listOf(Mail.identity(12, 4)), InboxChange.Read)
        state.add("Other", listOf(Mail.identity(13, 4)), InboxChange.Read, true)
        val changes = flagStatus(state.pending)
        assertTrue(changes.contains("Lesestatus " + mail.getInt("readChanges")))
        assertTrue(changes.contains("Markierungen " + mail.getInt("starChanges")))
        assertFalse(changes.contains("Private"))
    }

    @Test fun unconfirmedDavWritesAndConflictsAreDistinctFromPendingEdits() {
        val book = contract.getJSONObject("addressBook")
        val line = davStatus(DavKind.Contact, listOf(OfflineMark.Ready, OfflineMark.Verify, OfflineMark.Conflict))
        assertTrue(line.contains("offen " + book.getInt("edits")))
        assertTrue(line.contains("unbestätigt " + book.getInt("uncertain")))
        assertTrue(line.contains("Konflikte " + book.getInt("conflicts")))
        assertFalse(line.contains("http"))
    }

    @Test fun unconfirmedSubmissionCannotBeMistakenForAScheduledOrReadyJob() {
        fun state(due: Long, uncertain: Boolean?, owned: Boolean = true, active: Boolean = false) =
            deliveryCondition(due, uncertain, owned, active)
        assertEquals(DeliveryCondition.Waiting, state(4, false))
        assertEquals(DeliveryCondition.NoJob, state(4, false, false))
        assertEquals(DeliveryCondition.Unconfirmed, state(4, true, false))
        assertEquals(DeliveryCondition.Running, state(4, true, false, true))
        assertEquals(DeliveryCondition.MissingSent, state(-1, true, false))
        assertEquals(DeliveryCondition.Damaged, state(0, false))
        assertEquals(DeliveryCondition.Damaged, state(4, null))
        assertEquals(DeliveryCondition.Damaged, state(-7, false))
        val report = deliverySummary(listOf(DeliveryCondition.Waiting, DeliveryCondition.NoJob,
            DeliveryCondition.MissingSent, DeliveryCondition.Unconfirmed, DeliveryCondition.Damaged), 6)
        for (label in listOf("geplant", "ohne Auftrag", "Gesendet-Kopie fehlt", "unbestätigt", "nicht lesbar", "ungeprüft")) {
            assertTrue(report, report.contains("$label 1"))
        }
    }
}
