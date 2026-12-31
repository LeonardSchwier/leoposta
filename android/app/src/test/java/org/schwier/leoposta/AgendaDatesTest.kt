package org.schwier.leoposta

import java.io.File
import java.time.DayOfWeek
import java.time.LocalDate
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

internal val agendaContract = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
    .map { it.resolve("docs/contracts/calendar-views.json") }
    .first { it.isFile }.readText().let(::JSONObject)

internal val agendaFocus = LocalDate.parse(agendaContract.getString("focus"))

class AgendaDatesTest {
    @Test fun contractStartsOnMondayAndEndsAfterTheAdvertisedWindow() {
        assertEquals(1, agendaContract.getInt("version"))
        assertEquals(DayOfWeek.WEDNESDAY, agendaFocus.dayOfWeek)
        val week = AgendaDates.days(agendaFocus, AgendaMode.Week)
        assertEquals(7, week.size)
        assertEquals(agendaContract.getString("weekStart"), week.first().toString())
        val month = AgendaDates.days(agendaFocus, AgendaMode.Month)
        assertEquals(42, month.size)
        assertEquals(agendaContract.getString("monthStart"), month.first().toString())
        assertEquals(agendaContract.getString("monthEnd"), month.last().toString())
        val agenda = AgendaDates.days(agendaFocus, AgendaMode.Agenda)
        assertEquals(30, agenda.size)
        assertEquals(agendaFocus, agenda.first())
        assertEquals(agendaContract.getString("agendaLast"), agenda.last().toString())
        assertEquals(listOf(agendaFocus), AgendaDates.days(agendaFocus, AgendaMode.Day))
        for (window in listOf(week, month, agenda)) assertTrue(window.zipWithNext().all { (a, b) -> b == a.plusDays(1) })
    }

    @Test fun yearAndNavigationRespectLeapDaysAndRollover() {
        val leap = LocalDate.of(2028, 2, 29)
        val year = AgendaDates.days(leap, AgendaMode.Year)
        assertEquals(366, year.size)
        assertEquals(LocalDate.of(2028, 1, 1), year.first())
        assertEquals(LocalDate.of(2028, 12, 31), year.last())
        assertEquals(365, AgendaDates.days(agendaFocus, AgendaMode.Year).size)
        assertEquals(leap.plusYears(1), AgendaDates.step(leap, AgendaMode.Year, 1))
        assertEquals(leap, AgendaDates.step(leap.withDayOfYear(31), AgendaMode.Month, 1))
        assertEquals(leap.minusWeeks(2), AgendaDates.step(leap, AgendaMode.Week, -2))
        assertEquals(leap.plusDays(30), AgendaDates.step(leap, AgendaMode.Agenda, 1))
        assertEquals(year.last().plusDays(1), AgendaDates.step(year.last(), AgendaMode.Day, 1))
        assertEquals(DayOfWeek.MONDAY, AgendaDates.days(year.last(), AgendaMode.Week).first().dayOfWeek)
        for (mode in AgendaMode.entries) {
            assertEquals(agendaFocus, AgendaDates.step(agendaFocus, mode, Int.MAX_VALUE))
            assertTrue(AgendaDates.days(LocalDate.MAX, mode).isEmpty())
        }
    }
}
