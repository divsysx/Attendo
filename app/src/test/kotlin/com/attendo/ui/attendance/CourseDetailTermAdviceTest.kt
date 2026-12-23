package com.attendo.ui.attendance

import com.attendo.core.engine.AttendanceEngine
import com.attendo.core.engine.Tally
import com.attendo.core.model.Percent
import com.attendo.ui.components.formatTermTargetAdvice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import java.time.LocalDate

class CourseDetailTermAdviceTest {

    private val termEnd = LocalDate.of(2026, 11, 20)
    private val inTerm = LocalDate.of(2026, 11, 16)
    private val afterTerm = LocalDate.of(2026, 11, 21)

    @Test
    fun `course detail prefixes post-term target met while dashboard format stays concise`() {
        val advice = AttendanceEngine.adviseForTerm(
            tally = Tally(70, 80),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = afterTerm,
            termEnd = termEnd,
        )

        assertEquals("Term ended · 75% target met", formatCourseDetailTermAdvice(advice))
        assertEquals("75% target met", formatTermTargetAdvice(advice))
    }

    @Test
    fun `course detail prefixes post-term target missed while dashboard format stays concise`() {
        val advice = AttendanceEngine.adviseForTerm(
            tally = Tally(50, 80),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = afterTerm,
            termEnd = termEnd,
        )

        assertEquals("Term ended · 75% target missed", formatCourseDetailTermAdvice(advice))
        assertEquals("75% target missed", formatTermTargetAdvice(advice))
    }

    @Test
    fun `in-term advice passes through unchanged without Term ended prefix`() {
        val onTrack = AttendanceEngine.adviseForTerm(
            tally = Tally(9, 10),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 4,
            today = inTerm,
            termEnd = termEnd,
        )
        val noClasses = AttendanceEngine.adviseForTerm(
            tally = Tally(0, 0),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 10,
            today = inTerm,
            termEnd = termEnd,
        )
        val onTrackNoRemaining = AttendanceEngine.adviseForTerm(
            tally = Tally(9, 10),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = inTerm,
            termEnd = termEnd,
        )

        assertEquals(formatTermTargetAdvice(onTrack), formatCourseDetailTermAdvice(onTrack))
        assertFalse(formatCourseDetailTermAdvice(onTrack).contains("Term ended"))
        assertEquals("75% target · No classes held yet", formatCourseDetailTermAdvice(noClasses))
        assertEquals("75% target met · No classes left", formatCourseDetailTermAdvice(onTrackNoRemaining))
    }
}
