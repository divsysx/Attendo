package com.attendo.ui.attendance

import com.attendo.core.data.Glossary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FacultyPickerHelperTest {

    private val sampleGlossary = Glossary(
        mapOf(
            "DRB" to "Prof. D. R. Bhaskar",
            "AK" to "Dr. Ananya Kapoor",
            "RS" to "Prof. R. Sharma",
            "RS2" to "Prof. R. Sharma",
            "EMPTY" to "   ",
        ),
    )

    @Test
    fun `facultyOptionsFrom sorts alphabetically by full name then code and drops blanks`() {
        val options = FacultyPickerHelper.optionsFrom(sampleGlossary)
        assertEquals(
            listOf(
                "AK" to "Dr. Ananya Kapoor",
                "DRB" to "Prof. D. R. Bhaskar",
                "RS" to "Prof. R. Sharma",
                "RS2" to "Prof. R. Sharma",
            ),
            options,
        )
    }

    @Test
    fun `filter matches by code case-insensitively`() {
        val options = FacultyPickerHelper.optionsFrom(sampleGlossary)
        assertEquals(
            listOf("DRB" to "Prof. D. R. Bhaskar"),
            FacultyPickerHelper.filter(options, "drb"),
        )
    }

    @Test
    fun `filter matches by partial name case-insensitively`() {
        val options = FacultyPickerHelper.optionsFrom(sampleGlossary)
        assertEquals(
            listOf("AK" to "Dr. Ananya Kapoor"),
            FacultyPickerHelper.filter(options, "ananya"),
        )
    }

    @Test
    fun `filter with blank query returns all options`() {
        val options = FacultyPickerHelper.optionsFrom(sampleGlossary)
        assertEquals(options, FacultyPickerHelper.filter(options, "   "))
    }

    @Test
    fun `filter with unmatched query returns empty list for custom manual fallback`() {
        val options = FacultyPickerHelper.optionsFrom(sampleGlossary)
        assertTrue(FacultyPickerHelper.filter(options, "Grace Hopper").isEmpty())
    }

    @Test
    fun `isCustomInstructor detects unmatched non-blank values`() {
        val options = FacultyPickerHelper.optionsFrom(sampleGlossary)
        assertFalse(FacultyPickerHelper.isCustomInstructor("", options))
        assertFalse(FacultyPickerHelper.isCustomInstructor("   ", options))
        assertFalse(FacultyPickerHelper.isCustomInstructor("prof. d. r. bhaskar", options))
        assertTrue(FacultyPickerHelper.isCustomInstructor("Prof. Grace Hopper", options))
    }

    @Test
    fun `normalizeManualInstructor trims blanks to null and clamps to 120 chars`() {
        assertNull(FacultyPickerHelper.normalizeManualInstructor(""))
        assertNull(FacultyPickerHelper.normalizeManualInstructor("   \t\n  "))
        assertEquals("Dr. Ada", FacultyPickerHelper.normalizeManualInstructor("  Dr. Ada  "))
        val longName = "A".repeat(150)
        val clamped = FacultyPickerHelper.normalizeManualInstructor("  $longName  ")
        assertEquals(120, clamped?.length)
        assertEquals("A".repeat(120), clamped)
    }
}
