package org.schwier.leoposta

internal class FormattedReply(
    private val original: String, private val sender: String, private val signature: String, private val html: String
) {
    fun matches(body: String) = body == original

    inner class Choice(private val markdown: String) {
        fun choose(current: FormattedReply?, body: String): String? =
            markdown.takeIf { current === this@FormattedReply && matches(body) }
    }

    private fun isProtected(text: String) = text.contains("-----BEGIN PGP", true) || Smime.protectedBody(text)

    fun prepare(): Choice? {
        if (html.length !in 1..128 * 1024 || sender.length !in 1..2048 || signature.length > 8192 ||
            sender.any(Char::isISOControl) || isProtected(original) || isProtected(html)) return null
        return try {
            val quote = RichText.quoteHtml(html)
            if (quote.isBlank() || isProtected(quote)) return null
            val intro = if (signature.isBlank()) "" else "\n\n-- \n" + RichText.literal(signature)
            val heading = RichText.literal(sender)
            val markdown = "$intro\n\n$heading schrieb:\n$quote"
            if (markdown.length > 128 * 1024 || markdown.lineSequence().any { it.length > 8192 }) null
            else Choice(markdown)
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
