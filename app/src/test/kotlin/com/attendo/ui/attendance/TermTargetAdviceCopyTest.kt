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

        assertTrue("Expected crisp post-term met wording, got: $text", text == "75% target met")
        assertFalse("Must not repeat Term ended prefix: $text", text.contains("Term ended", ignoreCase = true))
        assertFalse("Must not say can miss after termEnd: $text", text.contains("can miss", ignoreCase = true))
        assertFalse("Must not say attend after termEnd: $text", text.contains("Attend", ignoreCase = true))
    }

    @Test
    fun `post-term target missed never says attend X more or extra classes`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(5999, 8000), // 74.9875% -> strictly below 75%
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = afterTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue("Expected exact post-term missed wording, got: $text", text == "75% target missed")
        assertFalse("Must not repeat Term ended prefix: $text", text.contains("Term ended", ignoreCase = true))
        assertFalse("Must not mention extra classes after termEnd: $text", text.contains("extra classes", ignoreCase = true))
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
    fun `in-term unreachable shortfall shows target missed with needed and remaining hours and no extra-class copy`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(5, 8),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 2,
            today = inTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue(
            "Expected exact target missed shortfall copy, got: $text",
            text == "75% target missed · need 4 hours (2 hours left)",
        )
        assertFalse("Must not mention extra classes: $text", text.contains("extra classes", ignoreCase = true))
    }

    @Test
    fun `in-term unreachable with zero remaining classes shows target missed and no classes left`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(5, 8),
            target = Percent.DEFAULT_TARGET,
            remainingScheduledUnits = 0,
            today = inTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue(
            "Expected exact zero-left copy, got: $text",
            text == "75% target missed · no classes left",
        )
        assertFalse("Must not mention extra classes: $text", text.contains("extra classes", ignoreCase = true))
    }

    @Test
    fun `in-term mathematically unreachable 100 percent target shows target missed`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(3, 4),
            target = Percent.FULL,
            remainingScheduledUnits = 10,
            today = inTerm,
            termEnd = termEnd,
        )
        val text = formatTermTargetAdvice(termAdvice)

        assertTrue(
            "Expected exact 100% missed copy, got: $text",
            text == "100% target missed",
        )
        assertFalse("Must not mention extra classes: $text", text.contains("extra classes", ignoreCase = true))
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

    @Test
    fun `overall post-term summary formats ended date and target without repeating Target missed`() {
        val termAdvice = AttendanceEngine.adviseForTerm(
            tally = Tally(5999, 8000),
            target = Percent.ofBasisPoints(8000),
            remainingScheduledUnits = 0,
            today = afterTerm,
            termEnd = termEnd,
        )
        val summary = overallPostTermSummary(termEnd, termAdvice)

        assertTrue("Expected Ended date and target, got: $summary", summary == "Ended 20 Nov 2026 · 80% target")
        assertFalse("Must not repeat Target missed: $summary", summary.contains("missed", ignoreCase = true))
        assertFalse("Must not mention extra classes: $summary", summary.contains("extra classes", ignoreCase = true))
    }
}
