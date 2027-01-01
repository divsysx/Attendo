package com.attendo.core.data

import com.attendo.core.engine.TimetableConflicts
import com.attendo.core.model.AcademicCalendar
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class EvenTimetableTest {
    private fun asset(name: String) = File("../app/src/main/assets/$name.csv").readText()
    private val imported = TimetableCsv.parse(asset("timetable"))
    private val rows = imported.bookings
    private val subjects = Glossary.parse(asset("subjects"))
    private val faculty = Glossary.parse(asset("faculty"))

    @Test
    fun `every printed block survives import and merging including the 8 AM column`() {
        assertTrue(imported.problems.toString(), imported.isClean)
        assertEquals(512, rows.size)
        assertEquals(858, rows.sumOf { it.units })
        assertEquals(rows.toSet(), TimetableCsv.mergeAdjacent(rows).toSet())
        assertEquals(17, imported.sections.size)
        assertEquals(mapOf(1 to 10, 2 to 14, 4 to 1),
            rows.filter { it.startHour == 8 }.groupingBy { it.units }.eachCount())
        val workshop = rows.single { it.startHour == 8 && it.units == 4 }
        assertEquals("1st Yr ECE-B", workshop.section)
        assertEquals("CW", workshop.subject)
        assertEquals("B3", workshop.batch)
        assertEquals("217", workshop.room)
        assertEquals(6, rows.count { it.room == null })
        assertTrue(rows.all { (it.room == null) == (it.subject == "SFL") })
        assertEquals(4, rows.count { it.room == "DUCC_EMT" })
    }

    @Test
    fun `all course stems survive seeding and instructors resolve without guest placeholders`() {
        val stems = rows.map { SectionSeeder.baseCode(it.subject, subjects) }.toSet()
        assertEquals(47, stems.size)
        assertEquals(subjects.entries.keys, stems)
        assertEquals("Net Zero Building Design", subjects["NBD"])
        assertEquals(42, faculty.size)
        assertEquals(18, rows.count { it.subject == "CM" && it.faculty == null })
        assertEquals(6, rows.count { it.subject.startsWith("NLP") && it.faculty == null })
        assertTrue(faculty.entries.keys.none { it in setOf("G_CM", "G_NLP") })
        assertEquals(faculty.entries.keys, rows.mapNotNull { it.faculty }.flatMap { it.split(" / ") }.toSet())
        assertEquals(setOf("VJ / SJY", "ART / DP", "ART / AKS", "ART / JP", "AKT / UJS", "AKT / AKS", "AKT / AT"),
            rows.mapNotNull { it.faculty }.filter { '/' in it }.toSet())
        for (section in imported.sections) {
            val plan = SectionSeeder.plan(rows, section, AcademicCalendar.DEFAULT_2026_27.termStart, null, subjects)
            assertEquals(rows.filter { it.section == section }.toSet(),
                plan.proposals.flatMap { it.sourceBookings }.toSet())
        }
    }

    @Test
    fun `room and faculty sweep distinguishes shared classes from double bookings`() {
        assertEquals(emptyList<String>(), TimetableConflicts.genuine(rows).map { it.label })
    }
}
