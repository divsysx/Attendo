package com.attendo.ui.attendance

import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.LocalDate

/**
 * Automated anti-truncation & narrow-width (`360dp`, `fontScale = 1.3f`) regression guard
 * across Dashboard, Day Review, Courses, shared components, and navigation chrome.
 *
 * Ensures no dynamic course name, top-bar subtitle, action button, or post-term strip
 * relies on fragile `maxLines = 1` + `TextOverflow.Ellipsis` or narrow squeezed columns.
 */
class AntiTruncationGuardTest {

    private fun repoFile(relativePath: String): File =
        generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .map { File(it, relativePath) }
            .first(File::exists)

    private fun sourceOf(relativePath: String): String = repoFile(relativePath).readText()

    private val singleLineEllipsisPattern = Regex(
        """Text\s*\((?:(?!\bText\s*\().)*?maxLines\s*=\s*1(?:(?!\bText\s*\().)*?TextOverflow\.Ellipsis""",
        setOf(RegexOption.DOT_MATCHES_ALL),
    )

    @Test
    fun `subjects csv contains long multi-word course names that require multi-line wrapping`() {
        val lines = repoFile("app/src/main/assets/subjects.csv")
            .readLines()
            .filter { it.isNotBlank() && !it.startsWith("#") }
            .drop(1) // header
        val names = lines.mapNotNull { it.split(",", limit = 2).getOrNull(1)?.trim() }

        assertTrue("Expected subjects.csv to be non-empty", names.isNotEmpty())
        assertTrue(
            "Expected Environmental Science long name in subjects.csv",
            names.contains("Environmental Science: Theory into Practice-II"),
        )
        assertTrue(
            "Expected Probability and Statistics long name in subjects.csv",
            names.contains("Probability and Statistics for Computer Science"),
        )
        assertTrue(
            "Expected Electronic Devices and Circuits in subjects.csv",
            names.contains("Electronic Devices and Circuits"),
        )
        val maxLen = names.maxOf { it.length }
        assertTrue("Expected longest real subject name >= 45 chars, got $maxLen", maxLen >= 45)
    }

    @Test
    fun `dashboardTopBarSubtitle uses concise date format so narrow phones never clip`() {
        val odd = Semester(
            id = 1L,
            year = 2026,
            type = SemesterType.ODD,
            startDate = LocalDate.of(2026, 7, 28),
            endDate = LocalDate.of(2026, 11, 20),
        )
        val subtitle = dashboardTopBarSubtitle(
            today = LocalDate.of(2026, 12, 22),
            semester = odd,
            section = "2nd Yr ECE-A",
        )

        assertEquals("Tue, 22 Dec · Odd 2026–27 · 2nd Yr ECE-A", subtitle)
        assertFalse("Must not use verbose weekday/month in top-bar subtitle", subtitle.contains("Tuesday"))
        assertFalse("Must not use verbose month in top-bar subtitle", subtitle.contains("December"))
    }

    @Test
    fun `AttendoTopBar renders subtitle full-width below TopAppBar with zero ellipsis`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/components/Common.kt")
        val topBarBlock = source.substringAfter("fun AttendoTopBar(")
            .substringBefore("fun GroupedTonalCard(")

        val insideTopAppBar = topBarBlock.substringAfter("TopAppBar(")
            .substringBefore("windowInsets =")
        val belowTopAppBar = topBarBlock.substringAfter("windowInsets =")

        assertFalse(
            "Subtitle must NOT be squeezed inside TopAppBar's narrow title slot beside action icons",
            insideTopAppBar.contains("if (subtitle != null)"),
        )
        assertTrue(
            "Subtitle must render full-width below TopAppBar",
            belowTopAppBar.contains("if (subtitle != null)"),
        )
        assertFalse(
            "Top-bar subtitle must not truncate with TextOverflow.Ellipsis",
            belowTopAppBar.contains("TextOverflow.Ellipsis"),
        )
    }

    @Test
    fun `DashboardScreen has zero single-line ellipsis traps on course names, strips, or buttons`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/DashboardScreen.kt")
        val matches = singleLineEllipsisPattern.findAll(source).map { it.value.take(120) }.toList()

        assertTrue(
            "DashboardScreen must not use fragile maxLines = 1 + TextOverflow.Ellipsis; found:\n${matches.joinToString("\n---\n")}",
            matches.isEmpty(),
        )

        val courseRowBlock = source.substringAfter("private fun CourseStatsRow(")
            .substringBefore("internal fun backlogDescription(")
        assertTrue(
            "CourseStatsRow must allow course name to wrap to at least 2 lines",
            courseRowBlock.contains("maxLines = 2") || !courseRowBlock.contains("maxLines = 1"),
        )
        assertFalse(
            "CourseStatsRow must not hard-cap course name with TextOverflow.Ellipsis",
            courseRowBlock.contains("TextOverflow.Ellipsis"),
        )
    }

    @Test
    fun `CoursesScreen CourseListRow does not truncate course names to one line`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/CoursesScreen.kt")
        val courseRowBlock = source.substringAfter("private fun CourseListRow(")
            .substringBefore("private fun SemesterHeader(")
        val matches = singleLineEllipsisPattern.findAll(courseRowBlock).toList()

        assertTrue(
            "CoursesScreen CourseListRow must not truncate course.name with maxLines = 1 + Ellipsis",
            matches.isEmpty(),
        )
    }

    @Test
    fun `DayReviewScreen has zero single-line ellipsis traps and widens time rail for 1_3x fontScale`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/DayReviewScreen.kt")
        val matches = singleLineEllipsisPattern.findAll(source).map { it.value.take(120) }.toList()

        assertTrue(
            "DayReviewScreen must not use fragile maxLines = 1 + TextOverflow.Ellipsis; found:\n${matches.joinToString("\n---\n")}",
            matches.isEmpty(),
        )

        val timeRailBlock = source.substringAfter("private fun SessionTimeRail(")
            .substringBefore("private fun StatusPill(")
        assertFalse(
            "SessionTimeRail must not hard-cap width at 46.dp (clips at 1.3x fontScale)",
            timeRailBlock.contains(".width(46.dp)"),
        )
    }

    @Test
    fun `Attendance shared components have zero single-line ellipsis traps`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/components/Attendance.kt")
        val matches = singleLineEllipsisPattern.findAll(source).map { it.value.take(120) }.toList()

        assertTrue(
            "Attendance.kt must not use fragile maxLines = 1 + TextOverflow.Ellipsis; found:\n${matches.joinToString("\n---\n")}",
            matches.isEmpty(),
        )
    }

    @Test
    fun `AttendoApp nav bar has zero single-line ellipsis traps`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/AttendoApp.kt")
        val matches = singleLineEllipsisPattern.findAll(source).toList()

        assertTrue("AttendoApp.kt must not use maxLines = 1 + TextOverflow.Ellipsis", matches.isEmpty())
    }

    @Test
    fun `PostTermExportPolicy action label stays concise for single-row narrow display`() {
        assertEquals("Export attendance CSV", POST_TERM_CSV_ACTION_LABEL)
        assertTrue(
            "Post-term CSV strip label should stay concise (<= 24 chars), got ${POST_TERM_CSV_ACTION_LABEL.length}",
            POST_TERM_CSV_ACTION_LABEL.length <= 24,
        )
    }
}
