package org.schwier.leoposta

import java.time.DateTimeException
import java.time.LocalDate

internal enum class AgendaMode { Month, Week, Day, Agenda, Year }

internal object AgendaDates {
    fun days(focus: LocalDate, mode: AgendaMode): List<LocalDate> {
        if (focus.year !in 1..9999) return emptyList()
        val anchor = when (mode) {
            AgendaMode.Month -> focus.withDayOfMonth(1)
            AgendaMode.Year -> focus.withDayOfYear(1)
            else -> focus
        }
        val first = when (mode) {
            AgendaMode.Month, AgendaMode.Week -> anchor.minusDays(anchor.dayOfWeek.value - 1L)
            else -> anchor
        }
        val count = when (mode) {
            AgendaMode.Month -> 42
            AgendaMode.Week -> 7
            AgendaMode.Day -> 1
            AgendaMode.Agenda -> 30
            AgendaMode.Year -> anchor.lengthOfYear()
        }
        return List(count) { first.plusDays(it.toLong()) }
    }

    fun step(focus: LocalDate, mode: AgendaMode, amount: Int): LocalDate {
        val n = amount.toLong()
        val next = try {
            when (mode) {
                AgendaMode.Month -> focus.plusMonths(n)
                AgendaMode.Week -> focus.plusWeeks(n)
                AgendaMode.Day -> focus.plusDays(n)
                AgendaMode.Agenda -> focus.plusDays(n * 30)
                AgendaMode.Year -> focus.plusYears(n)
            }
        } catch (_: DateTimeException) {
            return focus
        }
        return if (next.year in 1..9999) next else focus
    }
}
