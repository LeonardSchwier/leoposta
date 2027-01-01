package org.schwier.leoposta

import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.util.UUID
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

internal fun withInterruptedImap(run: (Account, AtomicInteger) -> Unit) {
    val host = "127.0.0.1"
    val attempts = AtomicInteger()
    val server = ServerSocket(0, 2, InetAddress.getByName(host))
    val session = FutureTask<Unit> {
        try {
            while (!server.isClosed) {
                server.accept().use { attempts.incrementAndGet() }
            }
        } catch (e: SocketException) {
            if (!server.isClosed) throw e
        }
    }
    try {
        thread(isDaemon = true, name = "fixture-imap") { session.run() }
        val account = Account("offline-${UUID.randomUUID()}@example.test", "fixture", host, host, server.localPort)
        run(account, attempts)
    } finally {
        server.close()
        session.get(30, TimeUnit.SECONDS)
    }
}
