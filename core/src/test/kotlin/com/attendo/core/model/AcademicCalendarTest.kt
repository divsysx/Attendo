package com.attendo.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

/**
 * The teaching calendar that ships with the app, and its default term dates.
 *
 * The default is what an install with no configured dates lands on, so it is the dates a
 * brand-new student's attendance is counted over. Getting it wrong silently counts attendance
 * over the wrong window — exams and prep leave included, or cut short before teaching ends — so
 * the exact day is pinned here.
 */
class AcademicCalendarTest {

    @Test
    fun `the default teaching term includes January 1 through April 30 only`() {
        val calendar = AcademicCalendar.DEFAULT_2026_27
        assertEquals(LocalDate.of(2027, 1, 1), calendar.termStart)
        assertEquals(LocalDate.of(2027, 4, 30), calendar.termEnd)
        assertFalse(calendar.isWithinTerm(LocalDate.of(2026, 12, 31)))
        assertTrue(calendar.isTeachingDay(LocalDate.of(2027, 1, 1)))
        assertTrue(calendar.isTeachingDay(LocalDate.of(2027, 4, 30)))
        assertFalse(calendar.isWithinTerm(LocalDate.of(2027, 5, 1)))
    }
}
