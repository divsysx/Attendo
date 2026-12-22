package com.attendo.core.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Exact decimal target parser tests for [Percent.parseInput].
 *
 * Ensures up to 2 decimal places convert directly to integer basis points with zero
 * floating-point arithmetic, and rejects out-of-range, >2-decimal, negative, or
 * malformed inputs instead of clamping or silently rounding.
 */
class PercentParseInputTest {

    @Test
    fun `accepts whole percentages from 0 to 100`() {
        assertEquals(0, Percent.parseInput("0")?.basisPoints)
        assertEquals(7500, Percent.parseInput("75")?.basisPoints)
        assertEquals(10_000, Percent.parseInput("100")?.basisPoints)
        assertEquals(Percent.ZERO, Percent.parseInput("0"))
        assertEquals(Percent.FULL, Percent.parseInput("100"))
    }

    @Test
    fun `accepts one and two decimal places with exact basis points`() {
        assertEquals(7550, Percent.parseInput("75.5")?.basisPoints)
        assertEquals(7505, Percent.parseInput("75.05")?.basisPoints)
        assertEquals(6667, Percent.parseInput("66.67")?.basisPoints)
        assertEquals(0, Percent.parseInput("0.00")?.basisPoints)
        assertEquals(1, Percent.parseInput("0.01")?.basisPoints)
        assertEquals(50, Percent.parseInput("0.5")?.basisPoints)
        assertEquals(10_000, Percent.parseInput("100.0")?.basisPoints)
        assertEquals(10_000, Percent.parseInput("100.00")?.basisPoints)
    }

    @Test
    fun `handles classic IEEE 754 float trap values without precision drift`() {
        assertEquals(7499, Percent.parseInput("74.99")?.basisPoints)
        assertEquals(2900, Percent.parseInput("29.00")?.basisPoints)
        assertEquals(5714, Percent.parseInput("57.14")?.basisPoints)
        assertEquals(1999, Percent.parseInput("19.99")?.basisPoints)
        assertEquals(8235, Percent.parseInput("82.35")?.basisPoints)
    }

    @Test
    fun `rejects out of range, too many decimals, negative, and malformed inputs`() {
        val invalid = listOf(
            "",
            " ",
            ".",
            "..",
            ".5",
            "75.",
            "75..5",
            "abc",
            "75%",
            "-1",
            "-0.5",
            "100.01",
            "100.1",
            "101",
            "150",
            "75.123",
            "75.125",
            "0.001",
            "12.3.4",
            "+75",
        )
        invalid.forEach { raw ->
            assertNull("Expected \"$raw\" to be rejected", Percent.parseInput(raw))
        }
    }
}
