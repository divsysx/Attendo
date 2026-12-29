package com.attendo.core.model

import com.attendo.core.data.TimetableCsv
import com.attendo.core.data.TimetableMigration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The pinned September edition's Saturday rows, read from the actual CSV. */
class RecurringSaturdaysTest {
    @Test
    fun `manual Saturdays before a recurring cutover remain working unless a holiday`() {
        val early = java.time.LocalDate.parse("2026-10-03")
        val holiday = early.plusWeeks(1)
        val cal = AcademicCalendar.DEFAULT_2026_27.copy(
            workingSaturdays = setOf(early, holiday), holidays = setOf(holiday),
        ).withEverySaturdayWorking(early.plusWeeks(2))
        assertTrue(cal.isTeachingDay(early))
        assertFalse(cal.isTeachingDay(holiday))
        assertTrue(cal.isTeachingDay(early.plusWeeks(2)))
    }


    private fun asset(name: String): String {
        // Tests run with the module directory as the working directory.
        val file = File("../app/src/main/assets/$name")
        assertTrue("missing bundled asset ${file.absolutePath}", file.isFile)
        return file.readText()
    }

    private val timetable = TimetableCsv.parse(asset("timetable.csv"))
    private val sections = timetable.sections
    private val recurringSections = TimetableMigration.saturdayStarts(timetable.bookings, emptyList()).keys
    private fun applies(section: String?) = RecurringSaturdays.appliesTo(section, recurringSections)

    // ---- the nine ------------------------------------------------------------

    @Test
    fun `every first year section is taught on Saturday`() {
        val firstYear = sections.filter { it.startsWith("1st Yr ") }

        // Six: CSE-A/B, ECE-A/B, EE-A/B. Pinned so a re-import that dropped a division
        // would fail here rather than silently leave that division out of the rule.
        assertEquals(firstYear.toString(), 6, firstYear.size)
        firstYear.forEach { section ->
            assertTrue(section, applies(section))
        }
    }

    @Test
    fun `the three fourth year sections the timetable teaches on Saturday are included`() {
        assertTrue(applies("4th Yr EE"))
        assertTrue(applies("4th Yr ECE-A"))
        assertTrue(applies("4th Yr ECE-B"))
    }

    @Test
    fun `exactly nine of the bundled sections are taught on Saturday`() {
        val recurring = sections.filter(::applies)

        assertEquals(recurring.toString(), 9, recurring.size)
    }

    @Test
    fun `sections without Saturday bookings keep their manual calendar`() {
        val undecided = sections.filter {
            it.startsWith("3rd Yr ") || it.startsWith("2nd Yr ")
        }

        assertTrue(undecided.isNotEmpty())
        undecided.forEach { section ->
            assertFalse(section, applies(section))
        }
    }

    @Test
    fun `the fourth year sections outside the three are not taught on Saturday`() {
        // The near miss the rule has to get right: 4th Yr CSE-A sits next to 4th Yr ECE-A
        // in the same year, and only one of them is in the set.
        assertFalse(applies("4th Yr CSE-A"))
        assertFalse(applies("4th Yr CSE-B"))
    }

    @Test
    fun `a first year rule does not swallow a section merely beginning with 1`() {
        assertFalse(applies("1st Yr"))
        assertFalse(applies("1st Year EE-A"))
    }

    // ---- a student who has not said ------------------------------------------

    @Test
    fun `a student who has not chosen a section is not assumed to be taught on Saturday`() {
        // The default has to be the model the app already had. Answering true here would
        // generate Saturday classes for every install that has not been seeded yet.
        assertFalse(applies(null))
        assertFalse(applies(""))
        assertFalse(applies("   "))
    }

    @Test
    fun `a section the timetable does not contain is not taught on Saturday`() {
        assertFalse(applies("5th Yr CSE-A"))
        assertFalse(applies("Not a section"))
    }

    @Test
    fun `surrounding space does not change the answer`() {
        // The stored section comes from a seeded CSV row, but it is a string the student
        // can set, and " 1st Yr EE-A" must not fall out of the rule.
        assertTrue(applies(" 1st Yr EE-A "))
        assertTrue(applies("4th Yr EE "))
    }

    @Test
    fun `the bundled upper years have exactly three Saturday sections`() {
        assertEquals(
            setOf("4th Yr EE", "4th Yr ECE-A", "4th Yr ECE-B"),
            recurringSections.filterNot { it.startsWith("1st Yr ") }.toSet(),
        )
    }
}
