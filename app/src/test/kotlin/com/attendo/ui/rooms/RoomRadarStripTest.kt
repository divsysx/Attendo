package com.attendo.ui.rooms

import com.attendo.core.model.RoomBooking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.DayOfWeek

class RoomRadarStripTest {

    @Test
    fun `maps single-hour and multi-hour bookings on the queried day into 9 to 17 busy hours`() {
        val bookings = listOf(
            RoomBooking(
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 1,
                room = "LH-101",
                subject = "CS201",
                section = "2nd Yr CSE-A",
            ),
            RoomBooking(
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 14,
                units = 2,
                room = "LH-101",
                subject = "CS202",
                section = "2nd Yr CSE-A",
            ),
            RoomBooking(
                dayOfWeek = DayOfWeek.TUESDAY,
                startHour = 11,
                units = 1,
                room = "LH-101",
                subject = "CS203",
                section = "2nd Yr CSE-A",
            ),
            RoomBooking(
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 12,
                units = 1,
                room = "LH-204",
                subject = "EC201",
                section = "2nd Yr ECE-A",
            ),
            // Sports hour with no room must be ignored
            RoomBooking(
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 16,
                units = 1,
                room = null,
                subject = "SFL",
                section = "2nd Yr EE-A",
            ),
        )

        val result = roomDayBusyHours(bookings, DayOfWeek.MONDAY)

        assertEquals(setOf(9, 14, 15), result["LH-101"])
        assertEquals(setOf(12), result["LH-204"])
        assertEquals(2, result.size)
    }

    @Test
    fun `returns empty map when no bookings match the queried day`() {
        val bookings = listOf(
            RoomBooking(
                dayOfWeek = DayOfWeek.WEDNESDAY,
                startHour = 10,
                units = 1,
                room = "LH-101",
                subject = "CS201",
                section = "2nd Yr CSE-A",
            ),
        )

        val result = roomDayBusyHours(bookings, DayOfWeek.FRIDAY)

        assertTrue(result.isEmpty())
    }
}
