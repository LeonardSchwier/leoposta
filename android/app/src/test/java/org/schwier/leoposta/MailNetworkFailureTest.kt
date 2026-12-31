package org.schwier.leoposta

import java.io.InterruptedIOException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.security.cert.CertificateException
import java.util.concurrent.CancellationException
import javax.mail.AuthenticationFailedException
import javax.mail.MessageRemovedException
import javax.mail.MessagingException
import javax.net.ssl.SSLException
import org.junit.Assert.*
import org.junit.Test

class MailNetworkFailureTest {
    @Test fun onlyActualNetworkFailuresAllowCachedMail() {
        for (error in listOf(UnknownHostException(), SocketTimeoutException(), SocketException())) {
            assertTrue(canReadMailCopy(error))
            assertTrue(canReadMailCopy(MessagingException("Connection unavailable", error)))
        }
        assertFalse(canReadMailCopy(MessagingException("SocketException")))
        assertFalse(canReadMailCopy(MessageRemovedException()))
        assertFalse(canReadMailCopy(java.io.IOException()))
    }

    @Test fun securityFailuresAndCancellationTakePrecedenceInEitherDirection() {
        for (failure in listOf(SSLException("TLS"), CertificateException(), AuthenticationFailedException(),
            CancellationException(), InterruptedException(), InterruptedIOException(), MessageRemovedException())) {
            if (failure is MessagingException) failure.setNextException(SocketException())
            else failure.initCause(SocketException())
            assertFalse(canReadMailCopy(failure))
            assertFalse(canReadMailCopy(SocketException().apply { initCause(failure) }))
        }
        assertFalse(canReadMailCopy(MessagingException("A002 NO [NONEXISTENT] missing", SocketTimeoutException())))
        assertFalse(canReadMailCopy(MessagingException("UIDVALIDITY changed", SocketException())))
    }

    @Test fun divergentMailBranchesAndSuppressedFailuresAreAmbiguous() {
        val alternate = object : MessagingException("Disconnected", SocketException()) {
            override fun getNextException(): Exception = CertificateException()
        }
        assertFalse(canReadMailCopy(alternate))
        assertFalse(canReadMailCopy(SocketException().apply { addSuppressed(AuthenticationFailedException()) }))
    }

    @Test fun cyclesAndExcessiveDepthAlwaysStop() {
        val socket = SocketException()
        val wrapper = Exception(socket)
        socket.initCause(wrapper)
        assertFalse(canReadMailCopy(socket))
        var chain: Exception = SocketTimeoutException()
        repeat(64) { chain = MessagingException("Disconnected", chain) }
        assertFalse(canReadMailCopy(chain))
    }
    @Test fun androidResolverAndRouteDescriptionsAreNotProtocolResponses() {
        assertTrue(canReadMailCopy(MessagingException("Unable to resolve host abc.invalid: No address associated with hostname", UnknownHostException())))
        assertTrue(canReadMailCopy(MessagingException("No route to host", SocketException())))
        assertFalse(canReadMailCopy(MessagingException("A0007 BAD invalid command", SocketException())))
        assertFalse(canReadMailCopy(MessagingException("* NO [UNAVAILABLE] retry", SocketException())))
    }
}
