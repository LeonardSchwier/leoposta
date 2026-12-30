package org.schwier.leoposta

import okhttp3.OkHttpClient
import okhttp3.Request
import org.jsoup.Jsoup
import org.jsoup.parser.Parser
import java.util.concurrent.TimeUnit

internal object Provider {
    private val label = Regex("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")
    fun validHost(name: String) = name.length in 3..253 && '.' in name &&
        name.split('.').all(label::matches) && name.substringAfterLast('.').any(Char::isLetter)

    fun domain(email: String): String {
        require(email.length <= 254 && validRecipient(email))
        return email.substringAfter('@').lowercase().also { require(validHost(it)) }
    }

    fun lookup(email: String): Account {
        val request = Request.Builder().url("https://autoconfig.thunderbird.net/v1.1/" + domain(email)).build()
        val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .callTimeout(8, TimeUnit.SECONDS).build()
        return client.newCall(request).execute().use { result ->
            require(result.isSuccessful)
            val source = requireNotNull(result.body).source()
            require(!source.request(200001))
            parse(email, source.readUtf8())
        }
    }

    fun parse(email: String, xml: String): Account {
        val domain = domain(email)
        require(xml.length <= 200000 && !xml.contains("<!DOCTYPE", true))
        val root = Jsoup.parse(xml, "", Parser.xmlParser()).select("clientConfig > emailProvider")
            .singleOrNull { it.select("domain").any { name -> name.text().equals(domain, true) } }
        requireNotNull(root)
        fun server(selector: String): Triple<String, Int, Boolean> {
            for (entry in root.select(selector)) {
                val host = entry.select("hostname").singleOrNull()?.text() ?: continue
                val port = entry.select("port").singleOrNull()?.text()?.toIntOrNull() ?: continue
                val mode = entry.select("socketType").singleOrNull()?.text()?.uppercase()
                if (port !in 1..65535 || !validHost(host) || mode !in listOf("SSL", "STARTTLS")) continue
                val methods = entry.select("authentication").map { it.text().lowercase() }
                if (methods.isNotEmpty() && methods.none { it.startsWith("password") || it == "plain" }) continue
                if (entry.select("username").any { it.text() != "%EMAILADDRESS%" }) continue
                return Triple(host, port, mode == "SSL")
            }
            throw IllegalArgumentException("Unsupported provider settings")
        }
        val incoming = server("incomingServer[type=imap]")
        val outgoing = server("outgoingServer[type=smtp]")
        return Account(email, "", incoming.first, outgoing.first, incoming.second, outgoing.second,
            incoming.third, outgoing.third)
    }
}
