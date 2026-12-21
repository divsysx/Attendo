package com.attendo.ui.attendance

import com.attendo.core.engine.AttendanceEngine
import com.attendo.core.engine.Tally
import com.attendo.core.model.Percent
import com.attendo.ui.components.formatTermTargetAdvice
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class TermTargetAdviceCopyTest {

    private val termEnd = LocalDate.of(2026, 11, 20)
    private val inTerm = LocalDate.of(2026, 11, 16)
    private val afterTerm = LocalDate.of(2026, 11, 21)

    @Test
    fun `post-term target met never says you can miss more`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(70, 80),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = afterTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue("Expected term ended met wording, got: $text", text.contains("Term ended"))
        assertTrue("Expected met wording, got: $text", text.contains("75% target met"))
        assertFalse("Must not say can miss after termEnd: $text", text.contains("can miss", ignoreCase = true))
        assertFalse("Must not say attend after termEnd: $text", text.contains("Attend", ignoreCase = true))
    }

    @Test
    fun `post-term target missed never says attend X more`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(5999, 8000), // 74.9875% -> strictly below 75%
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = afterTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue("Expected term ended missed wording, got: $text", text.contains("Term ended"))
        assertTrue("Expected missed wording, got: $text", text.contains("75% target missed"))
        assertFalse("Must not say Attend the next after termEnd: $text", text.contains("Attend the next", ignoreCase = true))
        assertFalse("Must not say can miss after termEnd: $text", text.contains("can miss", ignoreCase = true))
    }

    @Test
    fun `in-term catch-up possible shows normal attend guidance`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(5, 8),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 6,
            today = inTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue("Expected attend next 4 hours, got: $text", text.contains("Attend the next 4 hours"))
        assertTrue("Expected 75%, got: $text", text.contains("75%"))
    }

    @Test
    fun `in-term unreachable shortfall names remaining hours shortfall and extra classes`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(5, 8),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 2,
            today = inTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue("Expected cannot reach, got: $text", text.contains("Cannot reach 75%"))
        assertTrue("Expected remaining hours, got: $text", text.contains("2 hours left"))
        assertTrue("Expected shortfall, got: $text", text.contains("short by 2 hours"))
        assertTrue("Expected extra classes caveat, got: $text", text.contains("extra classes"))
    }

    @Test
    fun `fractional legacy targets are preserved verbatim in advice copy`() {
        val fractional = Percent.ofBasisPoints(7550) // 75.5%
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(60, 80), // 75.0% -> below 75.5%
            target = fractional,
            remainingScheduledUnits = 10,
            today = inTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue("Expected 75.5% preserved verbatim, got: $text", text.contains("75.5%"))
        assertFalse("Must not round 75.5% to 76%: $text", text.contains("76%"))
    }
}
