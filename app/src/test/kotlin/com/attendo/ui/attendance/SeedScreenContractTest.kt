package com.attendo.ui.attendance

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class SeedScreenContractTest {

    private fun sourceOf(relativePath: String): String =
        generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .map { File(it, relativePath) }
            .first(File::exists)
            .readText()

    private val seedScreen: String
        get() = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/SeedScreen.kt")

    @Test
    fun `screen reads selection-aware state clashes rather than plan clashes`() {
        assertTrue(
            "SeedScreen must read state.clashes",
            seedScreen.contains("state.clashes"),
        )
        assertFalse(
            "SeedScreen must not read stale state.plan?.clashes",
            seedScreen.contains("state.plan?.clashes"),
        )
    }

    @Test
    fun `clash banner and clash card share the same non-empty visibility gate`() {
        val clashBlock = seedScreen.substringAfter("state.clashes")
        val bannerIdx = clashBlock.indexOf("key = \"clashes-banner\"")
        val cardIdx = clashBlock.indexOf("key = \"clashes-card\"")
        assertTrue("Expected clashes-banner inside state.clashes block", bannerIdx >= 0)
        assertTrue("Expected clashes-card inside state.clashes block", cardIdx > bannerIdx)
    }

    @Test
    fun `selection summary appears above the primary create button in the final action item`() {
        val actionBlock = seedScreen.substringAfter("key = \"seed-action\"")
        val summaryIdx = actionBlock.indexOf("state.selectionSummary")
        val buttonIdx = actionBlock.indexOf("AttendoPrimaryButton(")
        assertTrue("Expected state.selectionSummary in seed-action item", summaryIdx >= 0)
        assertTrue("Expected AttendoPrimaryButton after state.selectionSummary", buttonIdx > summaryIdx)
        assertTrue(
            "Expected navigationBarsPadding on seed action area",
            actionBlock.contains("navigationBarsPadding()"),
        )
    }

    @Test
    fun `timetable problems banner appears before the final action area`() {
        val problemsIdx = seedScreen.indexOf("if (state.problems > 0)")
        val actionIdx = seedScreen.indexOf("key = \"seed-action\"")
        assertTrue("Expected problems banner before seed-action", problemsIdx in 0 until actionIdx)
    }

    @Test
    fun `independent needsBatchCheck note and backfill explanation survive without single-line truncation`() {
        assertTrue(seedScreen.contains("proposal.needsBatchCheck"))
        assertTrue(seedScreen.contains("Past classes will be ready to mark."))
        assertTrue(seedScreen.contains("Overlapping classes"))
        assertTrue(seedScreen.contains("No courses selected"))
        assertFalse(
            "SeedScreen must not introduce single-line ellipsis truncation",
            seedScreen.contains("TextOverflow.Ellipsis"),
        )
    }
}
