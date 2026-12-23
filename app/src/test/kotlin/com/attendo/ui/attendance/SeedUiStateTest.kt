package com.attendo.ui.attendance

import com.attendo.core.data.SectionSeeder
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.SessionKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.DayOfWeek
import java.time.LocalDate

class SeedUiStateTest {

    private val termStart = LocalDate.of(2026, 7, 28)

    private fun booking(
        day: DayOfWeek,
        startHour: Int,
        units: Int = 1,
        room: String? = "204",
        subject: String,
        kind: SessionKind = SessionKind.LECTURE,
        batch: String? = null,
    ) = RoomBooking(
        dayOfWeek = day,
        startHour = startHour,
        units = units,
        room = room,
        subject = subject,
        section = "2nd Yr ECE-A",
        faculty = "AP",
        kind = kind,
        batch = batch,
    )

    private val bookings = listOf(
        booking(DayOfWeek.MONDAY, 9, units = 1, room = "201", subject = "EDC"),
        booking(DayOfWeek.WEDNESDAY, 14, units = 2, room = "L3", subject = "EDC", kind = SessionKind.PRACTICAL, batch = "A1"),
        booking(DayOfWeek.THURSDAY, 14, units = 2, room = "L3", subject = "EDC", kind = SessionKind.PRACTICAL, batch = "A2"),
        booking(DayOfWeek.FRIDAY, 13, units = 2, room = "202", subject = "DEPV"),
        booking(DayOfWeek.FRIDAY, 13, units = 2, room = "203", subject = "MED"),
        booking(DayOfWeek.MONDAY, 11, units = 2, room = "L1", subject = "EMT", kind = SessionKind.PRACTICAL, batch = "A2"),
        booking(DayOfWeek.MONDAY, 11, units = 2, room = "L2", subject = "LIC", kind = SessionKind.PRACTICAL, batch = "A1"),
    )

    private fun plan(batch: String? = null) =
        SectionSeeder.plan(bookings, "2nd Yr ECE-A", termStart, batch = batch)

    @Test
    fun `clashes and totals match only the checked proposals`() {
        val seedPlan = plan()
        val state = SeedUiState(
            loaded = true,
            section = "2nd Yr ECE-A",
            plan = seedPlan,
            selected = setOf("EDC", "DEPV", "MED"),
        )

        assertEquals(listOf("DEPV", "EDC", "MED"), state.chosen.map { it.course.code })
        assertEquals(5, state.unitsChosen)
        assertEquals(listOf("Fri 1–3 PM: DEPV vs MED"), state.clashes.map { it.label })
        assertEquals("3 courses · 5 hours/week", state.selectionSummary)
        assertTrue(state.canApply)
    }

    @Test
    fun `unchecking and rechecking an elective updates clashes immediately`() {
        val seedPlan = plan(batch = "A1")
        val allCodes = seedPlan.proposals.map { it.course.code }.toSet()

        val withMed = SeedUiState(loaded = true, section = "2nd Yr ECE-A", batch = "A1", plan = seedPlan, selected = allCodes)
        assertEquals(listOf("Fri 1–3 PM: DEPV vs MED"), withMed.clashes.map { it.label })

        val withoutMed = withMed.copy(selected = allCodes - "MED")
        assertTrue(withoutMed.clashes.isEmpty())

        val rechecked = withoutMed.copy(selected = withoutMed.selected + "MED")
        assertEquals(listOf("Fri 1–3 PM: DEPV vs MED"), rechecked.clashes.map { it.label })
    }

    @Test
    fun `already tracked courses cannot re-enter chosen or clashes`() {
        val seedPlan = plan(batch = "A1")
        val allCodes = seedPlan.proposals.map { it.course.code }.toSet()

        val state = SeedUiState(
            loaded = true,
            section = "2nd Yr ECE-A",
            batch = "A1",
            plan = seedPlan,
            selected = allCodes,
            alreadyTracked = setOf("MED"),
        )

        assertFalse(state.chosen.any { it.course.code == "MED" })
        assertTrue(state.clashes.isEmpty())
    }

    @Test
    fun `selecting none produces zero courses zero hours and no clashes`() {
        val state = SeedUiState(
            loaded = true,
            section = "2nd Yr ECE-A",
            plan = plan(),
            selected = emptySet(),
        )

        assertTrue(state.chosen.isEmpty())
        assertTrue(state.clashes.isEmpty())
        assertEquals(0, state.unitsChosen)
        assertFalse(state.canApply)
        assertEquals("0 courses · 0 hours/week", state.selectionSummary)
    }

    @Test
    fun `singular summary formats one course and one hour`() {
        val state = SeedUiState(
            loaded = true,
            section = "2nd Yr ECE-A",
            plan = plan(),
            selected = setOf("EDC"),
        )

        assertEquals(1, state.chosen.size)
        assertEquals(1, state.unitsChosen)
        assertEquals("1 course · 1 hour/week", state.selectionSummary)
    }
}
