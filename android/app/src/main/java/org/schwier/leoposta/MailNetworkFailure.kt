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

private val refusedResponse = Regex(
    """(?m)^[ \t]*(?:(?:\*|[A-Za-z0-9._-]+)[ \t]+(?:NO|BAD)\b|(?:NO|BAD)[ \t]+\[)|(?i:\b(?:UIDVALIDITY|AUTHENTICATIONFAILED|NONEXISTENT)\b|\bUID\b.*\b(?:changed|stale|invalid|missing)\b)"""
)

internal fun canReadMailCopy(error: Exception): Boolean {
    val visited = ArrayList<Throwable>(12)
    var current: Throwable = error
    var network = false
    while (true) {
        if (visited.size == 12 || visited.any { it === current } || current.suppressed.isNotEmpty()) return false
        visited.add(current)
        when (current) {
            is SSLException, is CertificateException, is AuthenticationFailedException, is MessageRemovedException,
            is CancellationException, is InterruptedException, is Error -> return false
            is UnknownHostException, is SocketTimeoutException, is SocketException -> network = true
            is InterruptedIOException -> return false
            is com.sun.mail.iap.CommandFailedException, is com.sun.mail.iap.BadCommandException -> return false
        }
        val cause = current.cause
        val next = if (current is MessagingException) {
            if (refusedResponse.containsMatchIn(current.message.orEmpty())) return false
            current.nextException
        } else null
        if (cause != null && next != null && cause !== next) return false
        current = cause ?: next ?: return network
    }
}
