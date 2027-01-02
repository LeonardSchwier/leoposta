package org.schwier.leoposta

import java.io.File
import java.io.IOException
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.HttpUrl
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CalendarLibraryTest {
    private val sample = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/calendar-subscriptions.json") }
        .first { it.isFile }.readText().let(::JSONObject)
    private val valid = sample.getString("empty")
    private val truncated = sample.getString("invalid")
    private val address = sample.getString("url")
    private val name = sample.getString("name")
    private val hour = sample.getLong("refreshMs")

    @Test fun anEmptyCalendarIsCompleteAndDistinctFromAPartialDownload() {
        assertEquals(1, sample.getInt("version"))
        assertTrue(subscribedEvents(valid).isEmpty())
        for (partial in listOf(
            truncated, valid.replace("END:VCALENDAR", "BEGIN:VEVENT\r\nEND:VCALENDAR"),
            valid + valid, valid.replace("VERSION:2.0", "END:VEVENT"), valid.replace("VERSION:2.0", "BEGIN:VTIMEZONE")
        )) {
            assertThrows(IllegalArgumentException::class.java) { subscribedEvents(partial) }
        }
        assertTrue(subscribedEvents("\uFEFF$valid").isEmpty())
    }

    private class Files : CalendarFiles {
        override val lock = Any()
        var identity = "account-A"
        var entries = emptyList<DavFeed>()
        val copies = mutableMapOf<String, String>()
        var failCopy = false
        var failIndex = false
        var failAfterCommit = false
        var unreadable = false
        var copied: () -> Unit = {}
        override fun owner() = identity
        override fun list(): List<DavFeed> {
            if (unreadable) throw IOException()
            return entries
        }
        override fun save(all: List<DavFeed>) {
            check(Thread.holdsLock(lock))
            if (failIndex) throw IOException()
            check(all.all { it.saved < 0 || it.id in copies })
            entries = all
            if (failAfterCommit) throw IOException()
        }
        override fun readCopy(id: String) = copies[id] ?: throw IOException()
        override fun writeCopy(id: String, text: String) {
            check(Thread.holdsLock(lock) && entries.none { it.id == id })
            copies[id] = text
            copied()
            if (failCopy) throw IOException()
        }
        override fun deleteCopy(id: String) {
            check(Thread.holdsLock(lock) && entries.none { it.id == id })
            copies.remove(id)
        }
    }

    private val files = Files()
    private var now = 100L
    private var requests = 0
    private var cancelled = false
    private var duringDownload: () -> Unit = {}
    private var response = contents("first")
    private val books = CalendarLibrary(files, { now }, ::get) { if (cancelled) throw CancellationException() }

    private fun contents(version: String) = valid.replace("END:VCALENDAR", listOf(
        "BEGIN:VEVENT", "UID:" + sample.getString("uid"), "SUMMARY:" + sample.getString(version),
        "DTSTART;VALUE=DATE:" + sample.getString("day").replace("-", ""), "END:VEVENT", "END:VCALENDAR"
    ).joinToString("\r\n"))

    private fun get(target: HttpUrl): String {
        check(!Thread.holdsLock(files.lock))
        assertEquals("https", target.scheme)
        assertEquals(sample.getString("host"), target.host)
        requests++
        val action = duringDownload
        duringDownload = {}
        action()
        return response
    }

    private fun add(number: Int) = books.add("Garden $number", "$address?n=$number").feed

    @Test fun anAdditionalDateHasItsOwnClockInTheSavedCalendar() {
        val first = java.time.LocalDate.of(2027, 2, 10)
        fun times(start: String, extra: String, key: String = ""): List<String> {
            val text = valid.replace("END:VCALENDAR", listOf(
                "BEGIN:VEVENT", "UID:other", "SUMMARY:Visit", "DTSTART$key:$start",
                "RDATE$key:$extra", "END:VEVENT", "END:VCALENDAR").joinToString("\r\n"))
            return subscribedEvents(text).single().days(first, first.plusDays(2)).map { it.subscriptionStart() }
        }
        assertEquals(listOf("2027-02-10 09:00:00", "2027-02-11 15:00:00"),
            times("20270210T090000", "20270211T150000"))
        assertEquals(listOf("2027-02-10 09:00:00Z", "2027-02-11 15:00:00Z"),
            times("20270210T090000Z", "20270211T150000Z"))
        assertEquals(listOf("2027-02-10", "2027-02-11"), times("20270210", "20270211", ";VALUE=DATE"))
        val weekly = valid.replace("END:VCALENDAR", listOf("BEGIN:VEVENT", "UID:repeat",
            "DTSTART:20270210T083000", "RRULE:FREQ=WEEKLY;COUNT=2", "END:VEVENT", "END:VCALENDAR").joinToString("\r\n"))
        assertEquals("2027-02-17 08:30:00", subscribedEvents(weekly).single()
            .days(first, first.plusDays(8)).last().subscriptionStart())
    }

    @Test fun leavingCancelsTheActiveCallBeforeTheWorkerCanFinish() = runBlocking {
        val call = OkHttpClient().newCall(Request.Builder().url(sample.getString("httpsUrl")).build())
        val registered = CountDownLatch(1)
        val finish = CountDownLatch(1)
        val task = launch(Dispatchers.IO) {
            calendarOperation { observe ->
                observe(call)
                registered.countDown()
                check(finish.await(20, TimeUnit.SECONDS))
            }
        }
        try {
            assertTrue(registered.await(10, TimeUnit.SECONDS))
            task.cancel()
            assertTrue(call.isCanceled())
        } finally {
            finish.countDown()
            task.cancelAndJoin()
        }
    }

    @Test fun leavingDuringAnIncompleteResponseStopsBeforeParsingForNewAndSavedFeeds() {
        val old = books.add(name, address).feed
        val copy = files.copies.toMap()
        now += hour
        response = truncated
        for (existing in listOf(false, true)) {
            cancelled = false
            duringDownload = { cancelled = true }
            assertThrows(CancellationException::class.java) {
                if (existing) books.open(old) else books.add(name, address + "?second")
            }
            assertEquals(listOf(old), files.entries)
            assertEquals(copy, files.copies)
        }
    }

    @Test fun noSubscriptionOrCopyUntilTheFirstValidDownload() {
        response = truncated
        assertThrows(IllegalArgumentException::class.java) { books.add(name, address) }
        assertTrue(books.list().isEmpty() && files.copies.isEmpty())
        response = valid
        val added = books.add(name, address)
        assertTrue(added.events.isEmpty())
        assertFalse(added.stale)
        assertEquals(added.feed, books.list().single())
        assertEquals(valid, files.copies.getValue(added.feed.id))
        assertEquals(2, requests)
    }

    @Test fun unnamedCalendarsUseTheFeedTitleOrPublicHostAndKeepAnExplicitName() {
        response = sample.getString("named")
        val automatic = books.add(null, address)
        assertEquals(sample.getString("httpsUrl"), automatic.feed.url)
        assertEquals(name, automatic.feed.name)
        assertEquals("Custom", books.add("Custom", "$address?local").feed.name)
        response = valid
        assertEquals(sample.getString("host"), books.add(null, "$address?plain").feed.name)
        response = valid.replace("END:VCALENDAR", "X-WR-CALNAME:Garden\\, flowers\\nnext\r\nEND:VCALENDAR")
        assertEquals("Garden, flowers next", books.add(null, "$address?text").feed.name)
        assertEquals(4, requests)
    }

    @Test fun theSameInputExamplesAreAcceptedOrRefusedOnBothPlatforms() {
        val examples = sample.getJSONArray("examples")
        assertTrue(examples.length() >= 8)
        repeat(examples.length()) {
            val example = examples.getJSONObject(it)
            val text = example.getString("text")
            if (example.getBoolean("valid")) assertTrue(subscribedEvents(text).isEmpty())
            else assertThrows(example.getString("description"), IllegalArgumentException::class.java) {
                subscribedEvents(text)
            }
        }
    }

    @Test fun tenCalendarsThenNoNetworkUntilOneIsRemoved() {
        val maximum = sample.getInt("maxSubscriptions")
        assertEquals(10, maximum)
        val accepted = (1..maximum).map(::add)
        assertThrows(IllegalArgumentException::class.java) { add(11) }
        assertEquals(10, requests)
        assertEquals(accepted, books.list())
        val removed = accepted.first()
        books.remove(removed)
        assertFalse(removed.id in files.copies)
        val next = add(11)
        assertEquals(accepted.drop(1) + next, books.list())
        assertEquals(11, requests)
    }

    @Test fun rejectInvalidNamesInvalidUrlsAndNormalizedDuplicatesWithoutARequest() {
        for (invalid in listOf("", " ", "Bad\nname", "a".repeat(161))) {
            assertThrows(IllegalArgumentException::class.java) { books.add(invalid, address) }
        }
        assertThrows(IllegalArgumentException::class.java) { books.add(name, "http://calendar.example.test/") }
        val original = books.add(name, address).feed
        assertEquals(address.replaceFirst("webcal:", "https:"), original.url)
        assertThrows(IllegalArgumentException::class.java) { books.add(name, original.url) }
        assertThrows(IllegalArgumentException::class.java) { books.rename(original, "   ") }
        assertEquals(1, requests)
        assertEquals(original, books.list().single())
        assertFalse(original.toString().contains(original.url))
    }

    @Test fun refreshAtTheExactHourFromCompletionAndRetainTheLastGoodCopyOnFailure() {
        assertEquals(3_600_000L, hour)
        duringDownload = { now += 20_000 }
        val original = books.add(name, address)
        assertEquals(now, original.feed.saved)
        assertEquals(sample.getString("first"), original.events.single().field("SUMMARY"))
        val renamed = books.rename(original.feed, " " + sample.getString("renamed") + " ")
        assertEquals(sample.getString("renamed"), renamed.name)
        assertEquals(original.feed.id, renamed.id)
        assertEquals(original.feed.url, renamed.url)
        assertEquals(original.feed.saved, renamed.saved)
        now += hour - 1
        response = contents("second")
        val cached = books.open(renamed)
        assertEquals(sample.getString("first"), cached.events.single().field("SUMMARY"))
        assertEquals(1, requests)
        now++
        duringDownload = { now += 10_000 }
        val current = books.open(renamed)
        assertEquals(2, requests)
        assertEquals(now, current.feed.saved)
        assertNotEquals(renamed.id, current.feed.id)
        assertEquals(setOf(current.feed.id), files.copies.keys)
        assertFalse(current.stale)
        assertEquals(sample.getString("second"), current.events.single().field("SUMMARY"))
        now += hour
        response = truncated
        val failed = books.open(current.feed)
        assertTrue(failed.stale)
        assertEquals(sample.getString("second"), failed.events.single().field("SUMMARY"))
        assertEquals(current.feed, books.list().single())
        assertEquals(3, requests)
        response = valid
        assertTrue(books.open(current.feed).events.isEmpty())
        assertEquals(4, requests)
    }

    @Test fun aFreshSubscriptionOpensWithoutEditingEitherCalendar() {
        val original = books.add(name, address)
        val before = files.copies.toMap()
        files.failCopy = true
        files.failIndex = true
        val secondSession = CalendarLibrary(files, { now }, { error("Unexpected request") }) {}
        val page = secondSession.open(secondSession.list().single())
        assertEquals(sample.getString("first"), page.events.single().field("SUMMARY"))
        assertEquals(original.feed, page.feed)
        assertFalse(page.stale)
        assertEquals(before, files.copies)
        assertEquals(listOf(original.feed), books.list())
        assertEquals(1, requests)
    }

    @Test fun missingOrCorruptCopiesRetryEvenBeforeTheHourAndDoNotInventAnEmptyView() {
        val added = add(1)
        files.copies.clear()
        response = truncated
        assertThrows(IllegalArgumentException::class.java) { books.open(added) }
        response = contents("first")
        val restored = books.open(added)
        files.copies[restored.feed.id] = truncated
        assertEquals(1, books.open(restored.feed).events.size)
        assertEquals(4, requests)
        now = 0
        assertFalse(books.open(books.list().single()).stale)
        assertEquals(5, requests)
    }

    @Test fun rejectExpansionPastTheAddressLimitBeforeConfirmingOrDownloading() {
        val prefix = "https://calendar.example.test/"
        val near = prefix + "a".repeat(4096 - prefix.length)
        assertEquals(near, subscriptionUrl(near).toString())
        val long = prefix + "ä".repeat(1400)
        assertTrue(long.length < 4096)
        assertThrows(IllegalArgumentException::class.java) { subscriptionUrl(long) }
        assertThrows(IllegalArgumentException::class.java) { books.add(name, long) }
        assertEquals(0, requests)
        val accepted = subscriptionUrl(prefix + "ä.ics")
        assertEquals(accepted, subscriptionUrl(accepted.toString()))
    }

    @Test fun calendarSubscriptionsUsePublicHostNamesAndTheStandardHttpsPort() {
        assertEquals(sample.getString("httpsUrl"), subscriptionUrl(address.replace("webcal:", "WEBCALS:")).toString())
        assertEquals(sample.getString("httpsUrl"), subscriptionUrl(address.replace(".test/", ".test:443/")).toString())
        for (invalid in listOf(
            "https://calendar.localhost/", "https://calendar.local./", "https://192.0.2.1/",
            "https://calendar.example.test:8443/", "https://account@calendar.example.test/"
        )) assertThrows(IllegalArgumentException::class.java) { books.add(name, invalid) }
        assertEquals(0, requests)
    }

    @Test fun anOlderUnsupportedAddressCanBeRemovedWithoutOpeningOrRedownloadingIt() {
        val saved = DavFeed("earlier", name, "https://calendar.example.test/" + "%C3%A4".repeat(900), -1)
        files.entries = listOf(saved)
        val active = add(1)
        assertNull(saved.host)
        assertEquals(sample.getString("host"), active.host)
        assertThrows(IllegalArgumentException::class.java) { books.open(saved) }
        books.remove(saved)
        assertEquals(active, books.list().single())
        assertEquals(1, requests)
    }

    @Test fun anExistingEntryWithoutACopyCanRecover() {
        val legacy = DavFeed("old", name, address.replace("webcal:", "https:"), -1)
        files.entries = listOf(legacy)
        response = truncated
        assertThrows(IllegalArgumentException::class.java) { books.open(legacy) }
        assertEquals(legacy, books.list().single())
        response = contents("first")
        assertEquals(1, books.open(legacy).events.size)
        assertEquals(setOf(books.list().single().id), files.copies.keys)
    }

    @Test fun twoDownloadsCannotTakeTheLastSlotOrInsertTheSameAddress() {
        duringDownload = { books.add("Other", address) }
        assertThrows(IllegalArgumentException::class.java) { books.add(name, address) }
        assertEquals("Other", books.list().single().name)
        (2..9).forEach { add(it) }
        duringDownload = { add(10) }
        assertThrows(IllegalArgumentException::class.java) { add(11) }
        assertEquals(10, books.list().size)
        assertEquals("Garden 10", books.list().last().name)
        assertEquals(10, files.copies.size)
    }

    @Test fun oldSelectionsCannotUndoANewerRefreshRenameOrRemoval() {
        val first = add(1)
        now += hour
        duringDownload = { books.open(first) }
        assertThrows(CalendarChanged::class.java) { books.open(first) }
        val current = books.list().single()
        assertThrows(CalendarChanged::class.java) { books.remove(first) }
        assertThrows(CalendarChanged::class.java) { books.rename(first, "Overwritten") }
        assertEquals(current, books.list().single())
        now += hour
        duringDownload = { books.rename(current, "New name") }
        assertThrows(CalendarChanged::class.java) { books.open(current) }
        val renamed = books.list().single()
        assertEquals("New name", renamed.name)
        response = truncated
        duringDownload = { books.remove(renamed) }
        assertThrows(CalendarChanged::class.java) { books.open(renamed) }
        assertTrue(books.list().isEmpty() && files.copies.isEmpty())
    }

    @Test fun accountReplacementAndCancellationPreventPublicationAndStaleResults() {
        duringDownload = { files.identity = "account-B" }
        assertThrows(CalendarChanged::class.java) { add(1) }
        assertTrue(books.list().isEmpty() && files.copies.isEmpty())
        val first = add(1)
        now += hour
        duringDownload = { throw CancellationException() }
        assertThrows(CancellationException::class.java) { books.open(first) }
        files.copied = { cancelled = true }
        assertThrows(CancellationException::class.java) { books.open(first) }
        cancelled = false
        assertEquals(first, books.list().single())
        assertEquals(setOf(first.id), files.copies.keys)
    }

    @Test fun anIncompleteWriteNeverReplacesThePreviousCopy() {
        val before = add(1)
        val previous = files.copies.toMap()
        now += hour
        response = contents("second")
        files.failCopy = true
        assertThrows(IOException::class.java) { books.open(before) }
        files.failCopy = false
        files.failIndex = true
        assertThrows(IOException::class.java) { books.open(before) }
        assertThrows(IOException::class.java) { books.remove(before) }
        assertThrows(IOException::class.java) { books.rename(before, "Wrong") }
        assertEquals(listOf(before), books.list())
        assertEquals(previous, files.copies)
    }

    @Test fun anUnconfirmedIndexWriteMustNotDeleteThePublishedCopy() {
        files.failAfterCommit = true
        assertThrows(IOException::class.java) { add(1) }
        val published = books.list().single()
        assertEquals(contents("first"), files.copies.getValue(published.id))
        assertEquals(1, books.open(published).events.size)
        assertEquals(1, requests)
    }

    @Test fun anUncertainIndexIsNotEvidenceThatTheCopyIsUnused() {
        files.failAfterCommit = true
        files.copied = { files.unreadable = true }
        assertThrows(IOException::class.java) { add(1) }
        files.unreadable = false
        val published = books.list().single()
        assertEquals(contents("first"), files.copies.getValue(published.id))
    }

    @Test fun acceptOnlyBalancedNamedComponentsAtTheSharedDepthLimit() {
        fun wrap(value: String) = valid.replace("END:VCALENDAR", value + "END:VCALENDAR")
        for (invalid in listOf(
            "BEGIN:BAD TYPE\r\nEND:BAD TYPE\r\n",
            "BEGIN:X-ITEM\r\n".repeat(64) + "END:X-ITEM\r\n".repeat(64),
            "BEGIN:VEVENT\r\nBEGIN:VALARM\r\nEND:VEVENT\r\nEND:VALARM\r\n",
            "BEGIN:X-ITEM\r\nBEGIN:VEVENT\r\nEND:VEVENT\r\nEND:X-ITEM\r\n"
        )) assertThrows(IllegalArgumentException::class.java) { subscribedEvents(wrap(invalid)) }
        assertTrue(subscribedEvents(wrap("BEGIN:X-ITEM\r\n".repeat(63) + "END:X-ITEM\r\n".repeat(63))).isEmpty())
    }
}
