package org.schwier.leoposta

import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.Call
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ContactSuggestionsTest {
    private val shared = generateSequence(File(".").absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/contact-suggestions.json") }.first { it.isFile }.readText().let(::JSONObject)
    private val jane = shared.getJSONObject("contact")
    private val work = jane.getJSONArray("addresses").getString(0)
    private val home = jane.getJSONArray("addresses").getString(1)

    private fun card(name: String, vararg emails: String): DavDocument {
        val fields = emails.joinToString("") { "EMAIL:$it\r\n" }
        return DavDocument("BEGIN:VCARD\r\nVERSION:3.0\r\nUID:person\r\nFN:$name\r\n" +
            fields + "END:VCARD\r\n", DavKind.Contact)
    }

    private val contacts = recipientChoices(listOf(card(jane.getString("name"), work, home)))

    @Test fun nameAndAddressFindEachMailboxInTheConnectedBook() {
        assertEquals("compose.address-completion", shared.getString("id"))
        val matches = recipientSuggestions(jane.getString("query"), contacts)
        assertEquals(setOf(work, home), matches.map { it.email }.toSet())
        assertEquals(2, matches.size)
        assertTrue(matches.all { it.name == jane.getString("name") })
        for (key in listOf("copy", "blind")) {
            val row = shared.getJSONObject(key)
            val added = recipientChoices(listOf(card(row.getString("name"), row.getString("address"))))
            assertEquals(row.getString("address"), recipientSuggestions(row.getString("query"), contacts + added).single().email)
        }
        assertEquals(home, recipientSuggestions("Ne.HoM", contacts).single().email)
        assertTrue(recipientSuggestions("ane D", contacts).isEmpty())
    }

    @Test fun choosingByNamePreservesQuotedAndEarlierRecipients() {
        val first = shared.getString("first")
        for (separator in listOf(", ", "; ", ",   ")) {
            val prefix = "\"Doe, Jane\" <${work.uppercase()}>, $first$separator"
            val input = prefix + "do"
            val pick = recipientSuggestions(input, contacts).single()
            assertEquals(home, pick.email)
            assertEquals(prefix + home, applyRecipientChoice(input, input, pick, contacts))
        }
        val subject = first + "; DOE"
        val choice = recipientSuggestions(subject, contacts).first { it.email == home }
        assertEquals(first + "; " + home, applyRecipientChoice(subject, subject, choice, contacts))
    }

    @Test fun selectedAddressesAreRemovedBeforeApplyingTheLimit() {
        val row = shared.getJSONObject("crowd")
        val emails = row.getJSONArray("addresses").let { data -> List(data.length()) { data.getString(it) } }
        val choices = recipientChoices(emails.map { card(row.getString("name"), it) })
        val query = row.getString("query")
        val first = recipientSuggestions(query, choices)
        assertEquals(shared.getInt("limit"), first.size)
        val used = first.joinToString(", ") { it.email.uppercase() }
        val remaining = recipientSuggestions("$used, $query", choices)
        assertEquals(1, remaining.size)
        assertEquals(emails.toSet(), (first + remaining).map { it.email }.toSet())
    }

    @Test fun typedMailboxesAndMalformedOrOversizedTokensDoNotOfferAReplacement() {
        val row = shared.getJSONObject("literal")
        val literal = row.getString("address")
        val choices = contacts + recipientChoices(listOf(card("Jan", row.getString("similar"))))
        for (value in listOf("", " ", literal, literal.uppercase(), "Jan <$literal>", "$literal; ", "bad; doe",
            "\"broken, doe", "Jane <doe", "$literal\ndoe", "$literal doe", "do\u0000e", " ".repeat(8192) + "doe")) {
            assertTrue(recipientSuggestions(value, choices).isEmpty())
        }
        val max = (1..100).joinToString(", ") { "person$it@example.test" }
        assertTrue(recipientSuggestions("$max, doe", choices).isEmpty())
        val prefix = "$literal,".padEnd(8192 - 4)
        assertTrue(recipientSuggestions(prefix + "doe", choices).isEmpty())
    }

    @Test fun staleSelectionCannotReplaceEditedTextOrUseThePreviousAccount() {
        val old = recipientSuggestions("doe", contacts).first()
        assertNull(applyRecipientChoice("doe", "do", old, contacts))
        assertNull(applyRecipientChoice("doe", "doe", old, emptyList()))
        val other = recipientChoices(listOf(card("Jane Doe", work, home)))
        assertNull(applyRecipientChoice("doe", "doe", old, other))
        assertNull(applyRecipientChoice("someone", "someone", old, contacts))
        assertTrue(old.toString().let { !it.contains(old.email) && !it.contains(old.name) })
    }

    @Test fun allThreeFieldsShareTheSameLimitAtDisplayAndWhenChoosing() {
        val people = (1..100).map { "person$it@example.test" }
        val half = people.take(50).joinToString(", ")
        val rest = people.drop(50).joinToString(", ")
        val full = listOf(half, rest)
        val oneFree = listOf(half, people.drop(51).joinToString(", "))
        val choice = recipientSuggestions("Doe", contacts, oneFree).first()
        assertTrue(recipientSuggestions("Doe", contacts, full).isEmpty())
        assertNull(applyRecipientChoice("Doe", "Doe", choice, contacts, full))
        assertEquals(choice.email, applyRecipientChoice("Doe", "Doe", choice, contacts, oneFree))
        val repeated = listOf(half, people.takeLast(49).plus(people.first().uppercase()).joinToString(", "))
        assertEquals(2, recipientSuggestions("Doe", contacts, repeated).size)
        val prefix = people.first() + ", Doe"
        assertTrue(recipientSuggestions(prefix, contacts, listOf(people.drop(1).joinToString(", "), "")).isEmpty())
        assertEquals(choice.email, recipientSuggestions("Doe", contacts, listOf(half, oneFree[1] + ", " + choice.email)).single().email)
    }

    @Test fun anUnfinishedNeighborAllowsEditingButItsCompletedAddressesStillCount() {
        val people = (1..100).map { "user$it@example.test" }
        val completed = people.dropLast(1).joinToString(", ")
        val full = people.joinToString(", ")
        for (partial in listOf("Ja", "\"Doe, Ja", "Jane <ja", "someone@")) {
            val others = listOf("$completed; $partial", "")
            val visible = recipientSuggestions("Doe", contacts, others)
            assertEquals(2, visible.size)
            val chosen = visible.first()
            assertEquals(chosen.email, applyRecipientChoice("Doe", "Doe", chosen, contacts, others))
            val all = listOf("", "$full, $partial")
            assertTrue(recipientSuggestions("Doe", contacts, all).isEmpty())
            assertNull(applyRecipientChoice("Doe", "Doe", chosen, contacts, all))
        }
        assertTrue(recipientSuggestions("Doe", contacts, listOf("Ja, $full", "")).isEmpty())
        val prefix = "\"Doe, Jane\" <${people.last().uppercase()}>, Ja"
        assertTrue(recipientSuggestions("Doe", contacts, listOf(completed, prefix)).isEmpty())
    }

    @Test fun leavingTheEditorCancelsOnlyItsOwnAddressBookCall() = runBlocking {
        val pending = CountDownLatch(2)
        val release = CountDownLatch(1)
        val active = ConcurrentHashMap<String, Call>()
        val client = DavClient {
            OkHttpClient.Builder().addInterceptor { chain ->
                check(chain.request().method == "REPORT")
                active[chain.request().url.encodedPath] = chain.call()
                pending.countDown()
                check(release.await(20, TimeUnit.SECONDS))
                throw IOException("Fixture ended")
            }
        }
        fun read(path: String) = launch(Dispatchers.IO) {
            val login = DavLogin("https://dav.example.test/$path/", "fixture", "pass")
            try {
                client.contactChoices(login)
                fail("The interrupted book has no response")
            } catch (_: IOException) {
                Unit
            }
        }
        val previous = read("previous")
        val current = read("current")
        try {
            assertTrue(pending.await(10, TimeUnit.SECONDS))
            val oldCall = active.getValue("/previous/")
            val otherCall = active.getValue("/current/")
            assertFalse(oldCall.isCanceled())
            previous.cancel()
            assertTrue(oldCall.isCanceled())
            assertFalse(otherCall.isCanceled())
        } finally {
            release.countDown()
            previous.join()
            current.join()
        }
    }

    @Test fun anUnbalancedCardIsSkippedWithoutLosingTheOtherPeople() {
        val broken = DavDocument(card("Other", work).raw + "END:VCARD\r\n", DavKind.Contact)
        val rows = recipientChoices(listOf(broken, card("Jane Doe", home)))
        assertEquals(listOf(home), rows.map { it.email })
        assertEquals(home, recipientSuggestions("Doe", rows).single().email)
        assertTrue(recipientSuggestions("Other", rows).isEmpty())
    }

    @Test fun oneResourceCannotAssignAnotherCardsAddressToTheFirstName() {
        val batch = DavDocument(card("Jane Doe", work).raw + card("Other", home).raw, DavKind.Contact)
        assertTrue(recipientChoices(listOf(batch)).isEmpty())
    }

    @Test fun singleLettersAndFreshContactsWorkWithoutExposingTheOtherFields() {
        val row = shared.getJSONObject("literal")
        val typed = row.getString("address")
        val cc = recipientChoices(listOf(card("  Jane Doe  ", work)))
        assertEquals(work, recipientSuggestions("d", cc).single().email)
        assertEquals("Jane Doe", cc.single().name)
        val address = recipientSuggestions("jane.w", cc).single()
        assertEquals(work, applyRecipientChoice("jane.w", "jane.w", address, cc))
        assertEquals("$typed, $work", applyRecipientChoice("$typed,D", "$typed,D", address, cc))
        for (invalid in listOf("Jane <work", "\"unfinished <ja", "$typed D", "$typed, \"Doe, ja", "a@a@b", "$typed; $work")) {
            assertTrue(recipientSuggestions(invalid, cc).isEmpty())
        }
    }

    @Test fun namesArePlainTextAndInvalidOrRepeatedAddressesAreNotChoices() {
        val rows = recipientChoices(listOf(
            card("Jane\\nDoe\u202e", "invalid", "a..b@example.test", "victim@example.test\\nBcc: other@example.test",
                "x".repeat(252) + "@example.test", " $work ", work.uppercase()),
            card("Second", work, home)
        ))
        assertEquals(2, rows.size)
        assertEquals(setOf(work, home), rows.map { it.email }.toSet())
        assertTrue(rows.none { it.name.any { c -> c.isISOControl() || c == '\u202e' } })
        assertEquals(home, recipientSuggestions("Sec", rows).single().email)
    }
}
