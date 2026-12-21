package com.attendo.core.engine

import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.AttendanceWindow
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.ClassSession
import com.attendo.core.model.Percent
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionPattern
import com.attendo.core.model.SessionStatus
import com.attendo.core.model.UnitMask
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.DayOfWeek
import java.time.LocalDate

class TermTargetReachabilityTest {

    // Week of Mon 16 Nov 2026 .. Sat 21 Nov 2026
    private val mon = LocalDate.of(2026, 11, 16)
    private val tue = LocalDate.of(2026, 11, 17)
    private val wed = LocalDate.of(2026, 11, 18)
    private val thu = LocalDate.of(2026, 11, 19)
    private val fri = LocalDate.of(2026, 11, 20)
    private val sat = LocalDate.of(2026, 11, 21)

    private val baseCalendar = AcademicCalendar(
        termStart = LocalDate.of(2026, 7, 28),
        termEnd = sat,
    )

    private fun pattern(
        id: Long = 1L,
        courseId: Long = 10L,
        day: DayOfWeek,
        startHour: Int = 9,
        units: Int = 1,
        effectiveFrom: LocalDate = baseCalendar.termStart,
        effectiveTo: LocalDate? = null,
    ) = SessionPattern(
        id = id,
        courseId = courseId,
        dayOfWeek = day,
        startHour = startHour,
        units = units,
        effectiveFrom = effectiveFrom,
        effectiveTo = effectiveTo,
    )

    private fun session(
        courseId: Long = 10L,
        patternId: Long? = 1L,
        date: LocalDate,
        startHour: Int = 9,
        units: Int = 1,
        status: SessionStatus,
        cancellationReason: CancellationReason? = null,
    ) = ClassSession(
        id = 0L,
        courseId = courseId,
        patternId = patternId,
        date = date,
        startHour = startHour,
        unitsPlanned = units,
        unitsMask = if (status == SessionStatus.HELD) UnitMask.allPresent(units) else UnitMask.NONE,
        status = status,
        cancellationReason = cancellationReason,
    )

    // ---- effectiveTermEnd ---------------------------------------------------

    @Test
    fun `effectiveTermEnd picks the earlier of semester endDate and calendar termEnd`() {
        val earlierSemester = Semester(
            id = 1L,
            year = 2026,
            type = SemesterType.ODD,
            startDate = baseCalendar.termStart,
            endDate = thu,
        )
        val laterSemester = earlierSemester.copy(endDate = sat.plusDays(5))

        assertEquals(thu, AttendanceEngine.effectiveTermEnd(baseCalendar, earlierSemester))
        assertEquals(sat, AttendanceEngine.effectiveTermEnd(baseCalendar, laterSemester))
        assertEquals(sat, AttendanceEngine.effectiveTermEnd(baseCalendar, null))
    }

    // ---- remainingScheduledUnits --------------------------------------------

    @Test
    fun `remainingScheduledUnits respects min of semester endDate and calendar termEnd`() {
        // Daily 2-hour Monday, Wednesday, Friday patterns.
        val patterns = listOf(
            pattern(id = 1L, day = DayOfWeek.MONDAY, units = 2),
            pattern(id = 2L, day = DayOfWeek.WEDNESDAY, units = 2),
            pattern(id = 3L, day = DayOfWeek.FRIDAY, units = 2),
        )
        val semesterEndingWed = Semester(
            id = 1L,
            year = 2026,
            type = SemesterType.ODD,
            startDate = baseCalendar.termStart,
            endDate = wed,
        )

        // From Mon through Wed (semester ends Wed, even though calendar.termEnd is Sat):
        // Mon (2h) + Wed (2h) = 4h; Fri is excluded.
        val remaining = AttendanceEngine.remainingScheduledUnits(
            patterns = patterns,
            sessions = emptyList(),
            today = mon,
            calendar = baseCalendar,
            semester = semesterEndingWed,
        )

        assertEquals(4, remaining)
    }

    @Test
    fun `remainingScheduledUnits distinguishes recurringSaturdays from explicit workingSaturdays`() {
        val satPattern = pattern(id = 1L, day = DayOfWeek.SATURDAY, units = 3)

        // Non-recurring section without Saturday listed -> 0 remaining.
        assertEquals(
            0,
            AttendanceEngine.remainingScheduledUnits(
                patterns = listOf(satPattern),
                sessions = emptyList(),
                today = fri,
                calendar = baseCalendar,
                recurringSaturdays = false,
            ),
        )

        // Non-recurring section WITH explicit working Saturday -> 3 remaining.
        assertEquals(
            3,
            AttendanceEngine.remainingScheduledUnits(
                patterns = listOf(satPattern),
                sessions = emptyList(),
                today = fri,
                calendar = baseCalendar.copy(workingSaturdays = setOf(sat)),
                recurringSaturdays = false,
            ),
        )

        // Recurring-Saturday section -> 3 remaining even when workingSaturdays is empty.
        assertEquals(
            3,
            AttendanceEngine.remainingScheduledUnits(
                patterns = listOf(satPattern),
                sessions = emptyList(),
                today = fri,
                calendar = baseCalendar,
                recurringSaturdays = true,
            ),
        )

        // Holiday still overrides recurringSaturdays.
        assertEquals(
            0,
            AttendanceEngine.remainingScheduledUnits(
                patterns = listOf(satPattern),
                sessions = emptyList(),
                today = fri,
                calendar = baseCalendar.copy(holidays = setOf(sat)),
                recurringSaturdays = true,
            ),
        )
    }

    @Test
    fun `remainingScheduledUnits excludes today reviewed and cancelled slots but keeps unreviewed ones`() {
        val patterns = listOf(
            pattern(id = 1L, day = DayOfWeek.MONDAY, startHour = 9, units = 2),
            pattern(id = 2L, day = DayOfWeek.MONDAY, startHour = 11, units = 1),
            pattern(id = 3L, day = DayOfWeek.MONDAY, startHour = 14, units = 2),
            pattern(id = 4L, day = DayOfWeek.WEDNESDAY, startHour = 9, units = 2),
        )
        val sessions = listOf(
            // Pattern 1 today: already HELD -> 0 remaining (must not double-count pattern 1)
            session(patternId = 1L, date = mon, startHour = 9, units = 2, status = SessionStatus.HELD),
            // Pattern 2 today: CANCELLED -> 0 remaining (must not double-count pattern 2)
            session(
                patternId = 2L,
                date = mon,
                startHour = 11,
                units = 1,
                status = SessionStatus.CANCELLED,
                cancellationReason = CancellationReason.FACULTY_CANCELLED,
            ),
            // Pattern 3 today: still SCHEDULED (materialised) -> 2 remaining (must not double-count)
            session(patternId = 3L, date = mon, startHour = 14, units = 2, status = SessionStatus.SCHEDULED),
        )

        // Remaining: pattern 3 today (2h) + pattern 4 Wednesday (2h) = 4h.
        val remaining = AttendanceEngine.remainingScheduledUnits(
            patterns = patterns,
            sessions = sessions,
            today = mon,
            calendar = baseCalendar.copy(termEnd = thu),
        )

        assertEquals(4, remaining)
    }

    @Test
    fun `remainingScheduledUnits respects AttendanceWindow and counts scheduled adhoc extra classes`() {
        val patterns = listOf(
            pattern(id = 1L, day = DayOfWeek.MONDAY, units = 2),
            pattern(id = 2L, day = DayOfWeek.FRIDAY, units = 2),
        )
        val extraClass = session(
            patternId = null,
            date = tue,
            startHour = 15,
            units = 2,
            status = SessionStatus.SCHEDULED,
        )
        // Window starts Tuesday (e.g. personal joining date) and ends Thursday.
        val window = AttendanceWindow(from = tue, to = thu)

        // Monday is before window.from, Friday is after window.to -> only Tuesday's 2h adhoc counts.
        val remaining = AttendanceEngine.remainingScheduledUnits(
            patterns = patterns,
            sessions = listOf(extraClass),
            today = mon,
            calendar = baseCalendar,
            window = window,
        )

        assertEquals(2, remaining)
    }

    @Test
    fun `remainingScheduledUnits is zero once today is after termEnd`() {
        val patterns = listOf(pattern(id = 1L, day = DayOfWeek.MONDAY, units = 2))

        val remaining = AttendanceEngine.remainingScheduledUnits(
            patterns = patterns,
            sessions = emptyList(),
            today = sat.plusDays(1),
            calendar = baseCalendar,
        )

        assertEquals(0, remaining)
    }

    // ---- adviseForTerm ------------------------------------------------------

    @Test
    fun `adviseForTerm reports TERM_ENDED_MET and TERM_ENDED_MISSED after termEnd`() {
        val met = AttendanceEngine.adviseForTerm(
            tally = Tally(60, 80), // exactly 75%
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = sat.plusDays(1),
            termEnd = sat,
        )
        assertEquals(TermTargetStatus.TERM_ENDED_MET, met.status)
        assertTrue(met.termEnded)
        assertEquals(0, met.effectiveUnitsCanSkip)
        assertEquals(0, met.shortfallUnits)

        val missed = AttendanceEngine.adviseForTerm(
            tally = Tally(5999, 8000), // 74.9875% -> strictly below 75% in basis points
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = sat.plusDays(1),
            termEnd = sat,
        )
        assertEquals(TermTargetStatus.TERM_ENDED_MISSED, missed.status)
        assertTrue(missed.termEnded)
        assertFalse(missed.advice.meetsTarget)
        assertEquals(0, missed.effectiveUnitsCanSkip)
    }

    @Test
    fun `adviseForTerm reports CATCH_UP_POSSIBLE when unitsMustAttend fits in remainingScheduledUnits`() {
        // 5/8 = 62.5%; need 4 more consecutive units to reach 75% (9/12).
        val advice = AttendanceEngine.adviseForTerm(
            tally = Tally(5, 8),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 4,
            today = wed,
            termEnd = fri,
        )

        assertEquals(TermTargetStatus.CATCH_UP_POSSIBLE, advice.status)
        assertFalse(advice.termEnded)
        assertEquals(4, advice.advice.unitsMustAttend)
        assertEquals(0, advice.shortfallUnits)
    }

    @Test
    fun `adviseForTerm reports UNREACHABLE_IN_SCHEDULED_CLASSES with exact shortfall when remaining is too small`() {
        // 5/8 = 62.5%; need 4 units to reach 75%, only 2 scheduled units left -> short by 2.
        val advice = AttendanceEngine.adviseForTerm(
            tally = Tally(5, 8),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 2,
            today = thu,
            termEnd = fri,
        )

        assertEquals(TermTargetStatus.UNREACHABLE_IN_SCHEDULED_CLASSES, advice.status)
        assertFalse(advice.termEnded)
        assertTrue(advice.advice.targetReachable) // reachable only if extra classes are scheduled
        assertEquals(4, advice.advice.unitsMustAttend)
        assertEquals(2, advice.remainingScheduledUnits)
        assertEquals(2, advice.shortfallUnits)
    }

    @Test
    fun `adviseForTerm clamps effectiveUnitsCanSkip to remainingScheduledUnits while on track`() {
        // 90/100 at 75% target: mathematically can skip 20h, but only 5h remain before termEnd.
        val advice = AttendanceEngine.adviseForTerm(
            tally = Tally(90, 100),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 5,
            today = wed,
            termEnd = fri,
        )

        assertEquals(TermTargetStatus.ON_TRACK, advice.status)
        assertEquals(20, advice.advice.unitsCanSkip)
        assertEquals(5, advice.effectiveUnitsCanSkip)
    }

    @Test
    fun `adviseForTerm handles 100 percent target after a miss as mathematically unreachable`() {
        val advice = AttendanceEngine.adviseForTerm(
            tally = Tally(3, 4),
            target = Percent.FULL,
            remainingScheduledUnits = 10,
            today = wed,
            termEnd = fri,
        )

        assertEquals(TermTargetStatus.UNREACHABLE_IN_SCHEDULED_CLASSES, advice.status)
        assertFalse(advice.advice.targetReachable)
        assertEquals(0, advice.shortfallUnits)
    }

    @Test
    fun `manually adding scheduled adhoc extra class or pattern before termEnd flips UNREACHABLE back to CATCH_UP_POSSIBLE`() {
        // 5/8 = 62.5%; need 4 consecutive units to reach 75%.
        val tally = Tally(5, 8)
        val termCalendar = baseCalendar.copy(termEnd = fri)
        val existingPatterns = listOf(
            pattern(id = 1L, day = DayOfWeek.FRIDAY, units = 2),
        )

        val beforeRemaining = AttendanceEngine.remainingScheduledUnits(
            patterns = existingPatterns,
            sessions = emptyList(),
            today = wed,
            calendar = termCalendar,
        )
        assertEquals(2, beforeRemaining)
        val beforeAdvice = AttendanceEngine.adviseForTerm(
            tally = tally,
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = beforeRemaining,
            today = wed,
            termEnd = fri,
        )
        assertEquals(TermTargetStatus.UNREACHABLE_IN_SCHEDULED_CLASSES, beforeAdvice.status)

        // 1) Student schedules a 2-hour ad-hoc extra class on Thursday before termEnd.
        val extraClass = session(
            patternId = null,
            date = thu,
            startHour = 14,
            units = 2,
            status = SessionStatus.SCHEDULED,
        )
        val afterAdhocRemaining = AttendanceEngine.remainingScheduledUnits(
            patterns = existingPatterns,
            sessions = listOf(extraClass),
            today = wed,
            calendar = termCalendar,
        )
        assertEquals(4, afterAdhocRemaining)
        val afterAdhocAdvice = AttendanceEngine.adviseForTerm(
            tally = tally,
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = afterAdhocRemaining,
            today = wed,
            termEnd = fri,
        )
        assertEquals(TermTargetStatus.CATCH_UP_POSSIBLE, afterAdhocAdvice.status)
        assertEquals(0, afterAdhocAdvice.shortfallUnits)

        // 2) Or student adds a new 2-hour Thursday timetable pattern before termEnd.
        val addedPattern = pattern(id = 2L, day = DayOfWeek.THURSDAY, startHour = 11, units = 2)
        val afterPatternRemaining = AttendanceEngine.remainingScheduledUnits(
            patterns = existingPatterns + addedPattern,
            sessions = emptyList(),
            today = wed,
            calendar = termCalendar,
        )
        assertEquals(4, afterPatternRemaining)
        val afterPatternAdvice = AttendanceEngine.adviseForTerm(
            tally = tally,
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = afterPatternRemaining,
            today = wed,
            termEnd = fri,
        )
        assertEquals(TermTargetStatus.CATCH_UP_POSSIBLE, afterPatternAdvice.status)
    }
}
