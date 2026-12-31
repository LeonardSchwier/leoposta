package org.schwier.leoposta

import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class TaskStepsTest {
    private fun row(uid: String, vararg fields: String, href: String = "$uid.ics", etag: String = "\"v1\""): DavResource {
        val lines = listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", "UID:$uid", "SUMMARY:$uid") +
            fields + listOf("END:VTODO", "END:VCALENDAR")
        return DavResource(href, etag, DavDocument(lines.joinToString("\r\n", postfix = "\r\n"), DavKind.Task))
    }

    private val parent = row("root", "DUE;VALUE=DATE:20260204")
    private val done = row("first", "RELATED-TO:root", "STATUS:COMPLETED", "CREATED:20260101T000000Z", etag = "\"v3\"")
    private val open = row("second", "RELATED-TO;RELTYPE=PARENT:root", "STATUS:NEEDS-ACTION", "CREATED:20260102T000000Z")
    private val last = row("third", "RELATED-TO;reltype=parent:root", "COMPLETED:20260201T120000Z", "CREATED:20260103T000000Z")

    @Test fun directStepsStayWithTheirParentInDueOrder() {
        val early = row("early", "DUE;VALUE=DATE:20260201")
        val undated = row("undated")
        val finished = row("finished", "STATUS:COMPLETED", "COMPLETED:20260101T120000Z", "DUE;VALUE=DATE:20250101")
        val unrelated = row("sibling", "RELATED-TO;RELTYPE=SIBLING:root")
        val steps = TaskSteps(listOf(last, open, parent, finished, undated, done, early, unrelated))
        assertEquals(listOf(done, open, last), steps.children(parent))
        assertEquals("root", steps.parentUid(done))
        assertNull(steps.parentUid(unrelated))
        assertEquals(listOf(early, parent, done, open, last, unrelated, undated, finished), steps.ordered())
    }

    @Test fun orphansCyclesAndDeeperRelationshipsStayVisibleAndIndependent() {
        val orphan = row("missing", "RELATED-TO:outside")
        val a = row("a", "RELATED-TO:b")
        val b = row("b", "RELATED-TO:a")
        val self = row("self", "RELATED-TO:self")
        val nested = row("nested", "RELATED-TO:first")
        val rows = listOf(orphan, a, b, self, done, nested, parent, open)
        val steps = TaskSteps(rows)
        assertEquals(listOf(open), steps.children(parent))
        assertEquals(rows.size, steps.ordered().size)
        assertEquals(rows.toSet(), steps.ordered().toSet())
        for (row in rows - open) {
            assertNull(steps.parentUid(row))
            if (row !== parent) assertTrue(steps.children(row).isEmpty())
        }
    }

    @Test fun duplicateIdsAndAmbiguousLinksCannotTriggerWrites() {
        val duplicate = row("first", "RELATED-TO:root", href = "another.ics")
        val twoParents = row("ambiguous", "RELATED-TO:root", "RELATED-TO:other")
        val conflicting = row("conflicting", "RELATED-TO;RELTYPE=PARENT;RELTYPE=CHILD:root")
        val unsafe = row("unsafe", "RELATED-TO:root", "RECURRENCE-ID;VALUE=DATE:20260201")
        val rows = listOf(parent, done, duplicate, twoParents, conflicting, unsafe, open)
        assertEquals(listOf(open), TaskSteps(rows).children(parent))
        val both = TaskSteps(rows + row("root", href = "second-root.ics"))
        assertTrue(both.children(parent).isEmpty())
        assertNull(both.parentUid(open))
        assertEquals(rows.size + 1, both.ordered().size)
        assertTrue(TaskSteps(listOf(parent, open, row("other", href = open.href))).children(parent).isEmpty())
    }

    @Test fun advancingOnlyReopensCompletedDirectStepsFromTheSnapshot() {
        val cancelled = row("cancelled", "STATUS:CANCELLED", "RELATED-TO:root", "CREATED:20260104T000000Z")
        val rows = mutableListOf(parent, done, open, last, cancelled)
        val steps = TaskSteps(rows)
        rows.add(row("late", "RELATED-TO:root", "STATUS:COMPLETED"))
        val writes = mutableListOf<DavResource>()
        val result = steps.change(parent, StepAction.Advance, { writes.add(parent) }) { writes.add(it) }
        assertEquals(listOf(parent, done, last, cancelled), writes)
        assertSame(done, writes[1])
        assertEquals("\"v3\"", writes[1].etag)
        assertEquals(StepResult(3, 0), result)
    }

    @Test fun deletionCountsPartialFailureAndContinuesWithoutRetry() {
        val steps = TaskSteps(listOf(parent, done, open, last))
        val writes = mutableListOf<DavResource>()
        val result = steps.change(parent, StepAction.Delete, { writes.add(parent) }) {
            writes.add(it)
            if (it === open) throw DavConflict()
        }
        assertEquals(listOf(parent, done, open, last), writes)
        assertEquals(StepResult(2, 1), result)
    }

    @Test fun parentConflictAndCancellationStopSubsequentWrites() {
        val steps = TaskSteps(listOf(parent, done, open))
        val writes = mutableListOf<DavResource>()
        assertThrows(DavConflict::class.java) {
            steps.change(parent, StepAction.Delete, { throw DavConflict() }) { writes.add(it) }
        }
        assertTrue(writes.isEmpty())
        assertThrows(CancellationException::class.java) {
            steps.change(parent, StepAction.Delete, { writes.add(parent) }) {
                writes.add(it)
                throw CancellationException()
            }
        }
        assertEquals(listOf(parent, done), writes)
    }

    @Test fun foreignParentCannotWriteToThisList() {
        val steps = TaskSteps(listOf(parent, done))
        val foreign = row("root", href = "other.ics")
        assertTrue(steps.children(foreign).isEmpty())
        assertThrows(IllegalArgumentException::class.java) {
            steps.change(foreign, StepAction.Delete, { fail() }) { fail() }
        }
    }

    @Test fun reverseChildReferencesAndDuplicateUidsDoNotCreateAutomaticLeaves() {
        val branch = row("branch", "RELATED-TO:root", "RELATED-TO;RELTYPE=CHILD:outside")
        val duplicateUid = row("duplicate", "UID:other", "RELATED-TO:root")
        val child = row("child", "RELATED-TO:root", "RELATED-TO;RELTYPE=SIBLING:other")
        val repeated = row("repeated", "RELATED-TO:root", "RELATED-TO:root")
        val steps = TaskSteps(listOf(parent, branch, duplicateUid, child, repeated))
        assertEquals(listOf(child), steps.children(parent))
        assertEquals(5, steps.ordered().size)
    }

    @Test fun childParametersAndConflictingTypesPreventAutomaticChanges() {
        val headers = listOf("RELTYPE=\"CHILD\"", "X-LINK=one;RELTYPE=CHILD", "RELTYPE=child;X-LINK=one",
            "X-LINK=\"one:two\";RELTYPE=\"CHILD\"", "RELTYPE=SIBLING;RELTYPE=CHILD", "RELTYPE=CHILD;RELTYPE=PARENT",
            "RELTYPE=CHILD;RELTYPE=SIBLING", "RELTYPE=\"CHILD", "RELTYPE=")
        for (header in headers) {
            val branch = row("branch", "STATUS:COMPLETED", "RELATED-TO:root", "RELATED-TO;$header:outside")
            val steps = TaskSteps(listOf(parent, branch))
            assertTrue(header, steps.children(parent).isEmpty())
            for (action in StepAction.entries) {
                assertEquals(header, StepResult(0, 0), steps.change(parent, action, {}) { fail(header) })
            }
        }
    }

    @Test fun escapedParentIdsRoundTripAsText() {
        for ((wire, id) in listOf("a\\,b" to "a,b", "a\\;b" to "a;b", "a\\\\b" to "a\\b", " a " to " a ")) {
            val root = row(wire)
            val text = newDav(DavKind.Task, mapOf("SUMMARY" to "Leaf", taskParentKey to id))
            val leaf = DavResource("new.ics", "\"fresh\"", DavDocument(text, DavKind.Task))
            val quoted = row("quoted", "RELATED-TO;X-PARAM=\"one:two\";RELTYPE=\"PARENT\":$wire")
            val unrelated = row("other", "RELATED-TO:a")
            val steps = TaskSteps(listOf(root, leaf, quoted, unrelated))
            assertEquals(id, steps.rootUid(root))
            assertEquals(id, steps.parentUid(leaf))
            assertEquals(id, steps.parentUid(quoted))
            assertEquals(setOf(leaf, quoted), steps.children(root).toSet())
            assertNull(steps.parentUid(unrelated))
        }
    }

    @Test fun onlyUniqueSafeRootsCanReceiveNewSteps() {
        val limit = row("a".repeat(1024))
        val unsafe = listOf(row(""), row("blank", "UID:other"), row("a".repeat(1025)),
            row("control\\nvalue"), row("a\u0001b"), row("self", "RELATED-TO:self"), row("orphan", "RELATED-TO:missing"),
            row("unclear", "RELATED-TO;RELTYPE=SIBLING;RELTYPE=CHILD:other"),
            row("first", "RELATED-TO:root"), row("first", href = "duplicate.ics"), open)
        val steps = TaskSteps(unsafe + parent + limit)
        assertEquals("root", steps.rootUid(parent))
        assertEquals("a".repeat(1024), steps.rootUid(limit))
        assertNull(steps.rootUid(row("root")))
        for (row in unsafe) assertNull(steps.rootUid(row))
        assertNull(TaskSteps(listOf(parent, row("root", href = "other.ics"))).rootUid(parent))
        assertNull(TaskSteps(listOf(parent, row("other", href = parent.href))).rootUid(parent))
    }
}
