package com.attendo.ui.attendance

import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.Course
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class DayReviewPostTermTest {

    private val termStart = LocalDate.of(2026, 7, 28)
    private val termEnd = LocalDate.of(2026, 11, 20)
    private val holiday = LocalDate.of(2026, 10, 2)
    private val saturday = LocalDate.of(2026, 10, 3)
    private val afterTermEnd = LocalDate.of(2026, 11, 21)

    private val calendar = AcademicCalendar(
        termStart = termStart,
        termEnd = termEnd,
        holidays = setOf(holiday),
    )

    private val course = Course(id = 1L, name = "Networks", code = "CN")

    @Test
    fun `dates after termEnd show Term ended copy and hide Add an extra class`() {
        val state = DayReviewUiState(
            date = afterTermEnd,
            today = afterTermEnd,
            loaded = true,
            addableCourses = listOf(course),
            calendar = calendar,
            termEnd = termEnd,
        )

        assertTrue(state.isAfterTermEnd)
        assertFalse(state.canAddExtraClass)
        assertEquals("Term ended", dayReviewEmptyTitle(isTeachingDay = false, isAfterTermEnd = true))
        val body = dayReviewEmptyBody(
            calendar = calendar,
            date = afterTermEnd,
            termEnd = termEnd,
            isTeachingDay = false,
            isAfterTermEnd = true,
        )
        assertTrue("Expected formatted termEnd date, got: $body", body.contains("Term ended on 20 Nov 2026"))
        assertTrue("Expected no classes after term end note, got: $body", body.contains("No classes happen after term end"))
    }

    @Test
    fun `mid-term holidays and non-working Saturdays still allow Add an extra class`() {
        val holidayState = DayReviewUiState(
            date = holiday,
            today = holiday,
            loaded = true,
            addableCourses = listOf(course),
            calendar = calendar,
            termEnd = termEnd,
        )
        val saturdayState = DayReviewUiState(
            date = saturday,
            today = saturday,
            loaded = true,
            addableCourses = listOf(course),
            calendar = calendar,
            termEnd = termEnd,
        )

        assertFalse(holidayState.isAfterTermEnd)
        assertTrue(holidayState.canAddExtraClass)
        assertEquals("Not a teaching day", dayReviewEmptyTitle(isTeachingDay = false, isAfterTermEnd = false))
        assertTrue(
            dayReviewEmptyBody(calendar, holiday, termEnd, isTeachingDay = false, isAfterTermEnd = false)
                .startsWith("Holiday."),
        )

        assertFalse(saturdayState.isAfterTermEnd)
        assertTrue(saturdayState.canAddExtraClass)
        assertTrue(
            dayReviewEmptyBody(calendar, saturday, termEnd, isTeachingDay = false, isAfterTermEnd = false)
                .startsWith("Saturday (not a working one)."),
        )
    }
}
