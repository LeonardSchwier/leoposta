package org.schwier.leoposta

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.schwier.leoposta.MailShortcut.*

class MailShortcutTest {
    private val contract = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/mail-shortcuts.json") }
        .first { it.isFile }.readText().let(::JSONObject)

    private val actions = listOf(
        listOf(Palette), listOf(Menu), listOf(Preferences), listOf(Shortcuts, Shortcuts),
        listOf(Search), listOf(Escape), listOf(Compose, Compose, Compose), listOf(Next, Next),
        listOf(Previous, Previous), listOf(ExtendDown, ExtendUp), listOf(Reply), listOf(Archive),
        listOf(Delete, Delete), listOf(Star), listOf(Read), listOf(Move), listOf(Send)
    )

    @Test fun germanHelpMatchesEveryContractRow() {
        assertEquals(1, contract.getInt("version"))
        val rows = contract.getJSONArray("shortcuts")
        val expected = List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            val keys = row.getJSONArray("keys")
            val bindings = List(keys.length()) { i ->
                val chord = keys.getJSONArray(i)
                List(chord.length()) { chord.getString(it) }.joinToString("+")
            }
            row.getString("de") to bindings.joinToString(" / ")
        }
        assertEquals(expected, mailShortcutHelp)
    }

    @Test fun allContractBindingsDispatchInOrder() {
        val rows = contract.getJSONArray("shortcuts")
        assertEquals(actions.size, rows.length())
        actions.forEachIndexed { index, expected ->
            val keys = rows.getJSONObject(index).getJSONArray("keys")
            assertEquals(expected.size, keys.length())
            expected.forEachIndexed { i, action ->
                val chord = keys.getJSONArray(i)
                val tokens = List(chord.length()) { chord.getString(it) }
                assertEquals(tokens.toString(), action, mailShortcut(tokens.last(), command = "Ctrl" in tokens,
                    shift = "Shift" in tokens, editor = action == Send))
            }
        }
        assertEquals(MailShortcut.entries.toSet(), actions.flatten().toSet())
    }

    private val keys = ('A'..'Z').map { it.toString() } +
        listOf("F10", "?", "/", "Esc", ",", "Enter", "Delete", "↓", "↑", " ", "F11", "1", "")

    @Test fun unlistedChordsStayAvailableToTheSystem() {
        val supported = mailShortcutHelp.flatMap { it.second.split(" / ") }.toSet()
        for (key in keys) {
            if (key !in supported) assertNull(mailShortcut(key))
            if ("Ctrl+$key" !in supported) assertNull(mailShortcut(key, command = true))
        }
    }

    @Test fun searchKeepsTypingAndEditingKeys() {
        val commands = mapOf("K" to Palette, "?" to Shortcuts, "," to Preferences, "N" to Compose)
        for (key in keys) {
            assertEquals(if (key == "Esc") Escape else null, mailShortcut(key, typing = true))
            assertEquals(commands[key], mailShortcut(key, command = true, typing = true))
        }
        assertEquals(Shortcuts, mailShortcut("?", command = true, shift = true, typing = true))
    }

    @Test fun draftAcceptsOnlyEscapeAndExplicitSend() {
        for (key in keys) for (typing in listOf(false, true)) {
            assertEquals(if (key == "Esc") Escape else null, mailShortcut(key, editor = true, typing = typing))
            assertEquals(if (key == "Enter") Send else null,
                mailShortcut(key, command = true, editor = true, typing = typing))
        }
        assertNull(mailShortcut("Enter", command = true))
        assertNull(mailShortcut("Enter", command = true, shift = true, editor = true))
    }

    @Test fun shiftExtendsOnlyArrowsAndSupportsLayoutPunctuation() {
        val shifted = mapOf("↓" to ExtendDown, "↑" to ExtendUp, "?" to Shortcuts, "/" to Search)
        for (key in keys) {
            assertEquals(shifted[key], mailShortcut(key, shift = true))
            assertEquals(if (key == "?") Shortcuts else null, mailShortcut(key, command = true, shift = true))
            assertNull(mailShortcut(key, shift = true, typing = true))
        }
    }

    @Test fun altAndRepeatedPressesNeverDispatch() {
        for (key in keys) for (command in listOf(false, true)) for (shift in listOf(false, true)) {
            val editor = key == "Enter"
            assertNull(mailShortcut(key, command, shift, alt = true, editor = editor))
            assertNull(mailShortcut(key, command, shift, repeat = true, editor = editor))
        }
    }
}
