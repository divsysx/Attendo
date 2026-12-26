package com.attendo.core.engine

import com.attendo.core.data.Glossary
import com.attendo.core.data.SectionSeeder
import com.attendo.core.model.Course
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern

/**
 * Resolves the instructor(s) to display for a single course.
 *
 * Precedence:
 * 1. Manual [Course.instructor] override (when non-blank) — bypasses timetable lookup entirely.
 * 2. Timetable lookup scoped strictly by `(section, batch, baseCode, part)` AND intersected
 *    against the course's active [SessionPattern]s (`effectiveTo == null`) on
 *    `(dayOfWeek, startHour, kind)` (plus `room` when both sides specify one).
 *    Only if the active-pattern intersection is empty (e.g. the student manually shifted a slot
 *    or has no patterns yet) does it fall back to the `(section, batch, baseCode, part)` set.
 */
object InstructorResolver {

    private val TUTORIAL_TAG = Regex("""(?:-T$|\(\s*T\s*\))""", RegexOption.IGNORE_CASE)

    fun resolve(
        course: Course,
        patterns: List<SessionPattern>,
        section: String?,
        batch: String?,
        bookings: List<RoomBooking>,
        subjects: Glossary,
        faculty: Glossary,
        stemExceptions: Set<String> = emptySet(),
    ): List<String> {
        val manual = course.instructor?.trim()?.takeIf { it.isNotEmpty() }
        if (manual != null) return listOf(manual)

        if (bookings.isEmpty()) return emptyList()
        val trimmedCode = course.code.trim()
        if (trimmedCode.isEmpty()) return emptyList()

        val targetPart = when {
            trimmedCode.endsWith(" Lab", ignoreCase = true) -> CoursePart.LAB
            trimmedCode.endsWith(" Tutorial", ignoreCase = true) -> CoursePart.TUTORIAL
            else -> CoursePart.THEORY
        }
        val bareCode = when (targetPart) {
            CoursePart.LAB -> trimmedCode.dropLast(" Lab".length).trim()
            CoursePart.TUTORIAL -> trimmedCode.dropLast(" Tutorial".length).trim()
            CoursePart.THEORY -> trimmedCode
        }

        val trimmedSection = section?.trim()?.takeIf { it.isNotEmpty() } ?: return emptyList()
        val sectionBookings = RoomAvailability.forSection(bookings, trimmedSection)
        if (sectionBookings.isEmpty()) return emptyList()

        val subjectMatches = sectionBookings.filter { booking ->
            val bookingBase = SectionSeeder.baseCode(
                subject = booking.subject,
                subjects = subjects,
                stemExceptions = stemExceptions,
            )
            bookingBase.equals(bareCode, ignoreCase = true) && partOf(booking) == targetPart
        }
        if (subjectMatches.isEmpty()) return emptyList()

        val trimmedBatch = batch?.trim()?.takeIf { it.isNotEmpty() }
        val batchFiltered = filterForBatch(subjectMatches, trimmedBatch)

        val activePatterns = patterns.filter { it.effectiveTo == null }
        val chosen = if (activePatterns.isNotEmpty()) {
            val exactWithRoom = batchFiltered.filter { booking ->
                activePatterns.any { p -> matchesPattern(p, booking, requireRoom = true) }
            }
            when {
                exactWithRoom.isNotEmpty() -> exactWithRoom
                else -> {
                    val slotOnly = batchFiltered.filter { booking ->
                        activePatterns.any { p -> matchesPattern(p, booking, requireRoom = false) }
                    }
                    if (slotOnly.isNotEmpty()) slotOnly else batchFiltered
                }
            }
        } else {
            batchFiltered
        }

        val expanded = LinkedHashSet<String>()
        for (booking in chosen) {
            val rawFaculty = booking.faculty?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            faculty.namesOf(rawFaculty)
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .forEach { expanded += it }
        }
        return expanded.toList()
    }

    private enum class CoursePart { THEORY, LAB, TUTORIAL }

    private fun partOf(booking: RoomBooking): CoursePart = when {
        booking.kind == SessionKind.PRACTICAL -> CoursePart.LAB
        booking.kind == SessionKind.TUTORIAL -> CoursePart.TUTORIAL
        TUTORIAL_TAG.containsMatchIn(booking.subject) -> CoursePart.TUTORIAL
        else -> CoursePart.THEORY
    }

    private fun filterForBatch(
        rows: List<RoomBooking>,
        batch: String?,
    ): List<RoomBooking> {
        if (batch == null) return rows
        val labels = rows.mapNotNull { it.batch }.distinct()
        if (labels.isEmpty()) return rows
        return if (labels.any { it.equals(batch, ignoreCase = true) }) {
            rows.filter { it.batch == null || it.batch.equals(batch, ignoreCase = true) }
        } else {
            rows
        }
    }

    private fun matchesPattern(
        pattern: SessionPattern,
        booking: RoomBooking,
        requireRoom: Boolean,
    ): Boolean {
        if (pattern.dayOfWeek != booking.dayOfWeek) return false
        if (pattern.startHour != booking.startHour) return false
        if (pattern.kind != booking.kind) return false
        if (requireRoom) {
            val pRoom = pattern.room?.trim()?.takeIf { it.isNotEmpty() }
            val bRoom = booking.room?.trim()?.takeIf { it.isNotEmpty() }
            if (pRoom != null && bRoom != null && !pRoom.equals(bRoom, ignoreCase = true)) {
                return false
            }
        }
        return true
    }
}
