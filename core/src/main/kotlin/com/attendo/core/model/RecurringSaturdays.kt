package com.attendo.core.model

import java.time.DayOfWeek
import java.time.LocalDate

/** Use every Saturday booking for the section, including roomless and split-batch slots. */
object RecurringSaturdays {
    fun startsBySection(
        bookings: Iterable<RoomBooking>,
        startFor: (RoomBooking) -> LocalDate,
    ): Map<String, LocalDate> = bookings.asSequence()
        .filter { it.dayOfWeek == DayOfWeek.SATURDAY && it.section.isNotBlank() }
        .groupBy { it.section.trim() }
        .mapValues { (_, slots) -> slots.minOf(startFor) }

    fun appliesTo(section: String?, overrideSections: Set<String>? = null): Boolean {
        val name = section?.trim().orEmpty()
        return name.isNotEmpty() && overrideSections?.contains(name) == true
    }
}
