package com.attendo.core.engine

import com.attendo.core.data.Glossary
import com.attendo.core.model.Course
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.DayOfWeek
import java.time.LocalDate

class InstructorResolverTest {

    private val faculty = Glossary(
        mapOf(
            "AK" to "Dr. Arun Kumar",
            "BS" to "Prof. B. Singh",
            "VJ" to "Dr. V. Joshi",
            "SJY" to "Prof. S. Yadav",
        ),
    )

    private val subjects = Glossary(
        mapOf(
            "FMB" to "Fluid Mechanics",
            "ECW" to "Electronic Workshop",
            "ADEC" to "Analog & Digital Circuits",
        ),
    )

    @Test
    fun `manual course instructor overrides timetable lookup`() {
        val course = Course(id = 1, name = "Fluid Mechanics", code = "FMB", instructor = "  Dr. Custom  ")
        val bookings = listOf(
            RoomBooking(DayOfWeek.MONDAY, 9, 1, "101", "FMB", "2nd Yr ME-A", "AK", SessionKind.LECTURE, null),
        )

        val resolved = InstructorResolver.resolve(
            course = course,
            patterns = emptyList(),
            section = "2nd Yr ME-A",
            batch = "A1",
            bookings = bookings,
            subjects = subjects,
            faculty = faculty,
        )

        assertEquals(listOf("Dr. Custom"), resolved)
    }

    @Test
    fun `active pattern intersection isolates single batch instructor under secondary batch scheme`() {
        val course = Course(id = 1, name = "Fluid Mechanics Lab", code = "FMB Lab")
        val bookings = listOf(
            RoomBooking(DayOfWeek.TUESDAY, 14, 2, "L-1", "FMB", "2nd Yr ME-A", "AK", SessionKind.PRACTICAL, "A"),
            RoomBooking(DayOfWeek.THURSDAY, 14, 2, "L-2", "FMB", "2nd Yr ME-A", "BS", SessionKind.PRACTICAL, "B"),
        )
        val patterns = listOf(
            SessionPattern(
                id = 10,
                courseId = 1,
                dayOfWeek = DayOfWeek.TUESDAY,
                startHour = 14,
                units = 2,
                kind = SessionKind.PRACTICAL,
                room = "L-1",
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ),
        )

        val resolved = InstructorResolver.resolve(
            course = course,
            patterns = patterns,
            section = "2nd Yr ME-A",
            batch = "A1",
            bookings = bookings,
            subjects = subjects,
            faculty = faculty,
        )

        assertEquals(listOf("Dr. Arun Kumar"), resolved)
    }

    @Test
    fun `active pattern intersection distinguishes parallel rooms for same slot`() {
        val course = Course(id = 1, name = "Electronic Workshop Lab", code = "ECW Lab")
        val bookings = listOf(
            RoomBooking(DayOfWeek.TUESDAY, 11, 2, "311", "ECW", "1st Yr ECE-A", "VJ / SJY", SessionKind.PRACTICAL, "A2"),
            RoomBooking(DayOfWeek.TUESDAY, 11, 2, "312", "ECW", "1st Yr ECE-A", "BS", SessionKind.PRACTICAL, "A1"),
        )
        val patterns = listOf(
            SessionPattern(
                id = 11,
                courseId = 1,
                dayOfWeek = DayOfWeek.TUESDAY,
                startHour = 11,
                units = 2,
                kind = SessionKind.PRACTICAL,
                room = "311",
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ),
        )

        val resolved = InstructorResolver.resolve(
            course = course,
            patterns = patterns,
            section = "1st Yr ECE-A",
            batch = "A2",
            bookings = bookings,
            subjects = subjects,
            faculty = faculty,
        )

        assertEquals(listOf("Dr. V. Joshi", "Prof. S. Yadav"), resolved)
    }

    @Test
    fun `retired patterns are ignored in favor of active patterns`() {
        val course = Course(id = 1, name = "Analog & Digital Circuits", code = "ADEC")
        val bookings = listOf(
            RoomBooking(DayOfWeek.MONDAY, 9, 1, "201", "ADEC", "2nd Yr ECE-A", "AK", SessionKind.LECTURE, null),
            RoomBooking(DayOfWeek.WEDNESDAY, 10, 1, "202", "ADEC", "2nd Yr ECE-A", "BS", SessionKind.LECTURE, null),
        )
        val patterns = listOf(
            SessionPattern(
                id = 1,
                courseId = 1,
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 1,
                kind = SessionKind.LECTURE,
                room = "201",
                effectiveFrom = LocalDate.of(2026, 7, 28),
                effectiveTo = LocalDate.of(2026, 8, 15),
            ),
            SessionPattern(
                id = 2,
                courseId = 1,
                dayOfWeek = DayOfWeek.WEDNESDAY,
                startHour = 10,
                units = 1,
                kind = SessionKind.LECTURE,
                room = "202",
                effectiveFrom = LocalDate.of(2026, 8, 16),
                effectiveTo = null,
            ),
        )

        val resolved = InstructorResolver.resolve(
            course = course,
            patterns = patterns,
            section = "2nd Yr ECE-A",
            batch = null,
            bookings = bookings,
            subjects = subjects,
            faculty = faculty,
        )

        assertEquals(listOf("Prof. B. Singh"), resolved)
    }

    @Test
    fun `falls back to section and batch match when student shifted all slots`() {
        val course = Course(id = 1, name = "Analog & Digital Circuits", code = "ADEC")
        val bookings = listOf(
            RoomBooking(DayOfWeek.MONDAY, 9, 1, "201", "ADEC", "2nd Yr ECE-A", "AK", SessionKind.LECTURE, null),
            RoomBooking(DayOfWeek.MONDAY, 9, 1, "205", "ADEC", "2nd Yr ECE-B", "BS", SessionKind.LECTURE, null),
        )
        val shiftedPattern = SessionPattern(
            id = 3,
            courseId = 1,
            dayOfWeek = DayOfWeek.FRIDAY,
            startHour = 16,
            units = 1,
            kind = SessionKind.LECTURE,
            room = "999",
            effectiveFrom = LocalDate.of(2026, 7, 28),
        )

        val resolved = InstructorResolver.resolve(
            course = course,
            patterns = listOf(shiftedPattern),
            section = "2nd Yr ECE-A",
            batch = null,
            bookings = bookings,
            subjects = subjects,
            faculty = faculty,
        )

        assertEquals(listOf("Dr. Arun Kumar"), resolved)
    }
}
