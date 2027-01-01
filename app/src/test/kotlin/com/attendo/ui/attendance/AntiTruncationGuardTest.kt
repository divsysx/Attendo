package com.attendo.ui.attendance

import com.attendo.core.model.CancellationReason
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.ui.hourLabel
import com.attendo.ui.label
import com.attendo.ui.rooms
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
            names.contains("Environmental Science: Theory into Practice-I"),
        )
        assertTrue(
            "Expected introductory engineering name in subjects.csv",
            names.contains("Introduction To Electrical And Electronics Engineering"),
        )
        assertTrue(
            "Expected Constitutional Values and Fundamental Duties in subjects.csv",
            names.contains("Constitutional Values and Fundamental Duties"),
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

    @Test
    fun `remaining Android screens have zero single-line ellipsis traps on titles, rooms, or actions`() {
        val screens = listOf(
            "app/src/main/kotlin/com/attendo/ui/attendance/CoursesScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/attendance/CourseDetailScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/attendance/CourseEditorScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/attendance/SeedScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/rollover/RolloverGate.kt",
            "app/src/main/kotlin/com/attendo/ui/rooms/RoomsScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/rooms/RoomDetailScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/community/CommunityCards.kt",
            "app/src/main/kotlin/com/attendo/ui/community/MyCommunityScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/settings/SettingsScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/settings/AttendanceTargetsScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/settings/AccountSettingsScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/settings/BackupScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/settings/ReportingIdentityScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/settings/HolidaysScreen.kt",
            "app/src/main/kotlin/com/attendo/ui/settings/WorkingSaturdaysScreen.kt",
        )
        val violations = screens.mapNotNull { path ->
            val matches = singleLineEllipsisPattern.findAll(sourceOf(path)).map { it.value.take(120) }.toList()
            if (matches.isEmpty()) null else "$path:\n${matches.joinToString("\n---\n")}"
        }
        assertTrue(
            "Remaining screens must not use fragile maxLines = 1 + TextOverflow.Ellipsis:\n${violations.joinToString("\n===\n")}",
            violations.isEmpty(),
        )
    }

    @Test
    fun `SettingsScreen uses clean vector icons instead of structural emojis`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/settings/SettingsScreen.kt")
        assertFalse("SettingsScreen must not use structural ⭐ emoji", source.contains("⭐"))
        assertFalse("SettingsScreen must not use structural ☕ emoji", source.contains("☕"))
    }

    @Test
    fun `PercentPicker uses tabular numerals and exact 2-decimal input`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/components/Pickers.kt")
        assertTrue(
            "Pickers.kt PercentPicker must enforce tabular numerals (tnum)",
            source.contains("""fontFeatureSettings = "tnum""""),
        )
        assertTrue(
            "Pickers.kt PercentPicker must use KeyboardType.Decimal",
            source.contains("KeyboardType.Decimal"),
        )
        assertTrue(
            "Pickers.kt PercentPicker must use exact Percent.parseInput",
            source.contains("Percent.parseInput"),
        )
    }

    @Test
    fun `AttendanceTargetsScreen preserves fractional targets in bulk apply confirmation`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/settings/AttendanceTargetsScreen.kt")
        assertFalse(
            "AttendanceTargetsScreen must not silently round fractional bulk targets with format(0)",
            source.contains("bulk.format(0)"),
        )
        assertTrue(
            "AttendanceTargetsScreen must preserve up to 2 decimals with bulk.format(2)",
            source.contains("bulk.format(2)"),
        )
    }

    @Test
    fun `RoomsScreen removes floating ruler and frames active hour with a rounded outline`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/rooms/RoomsScreen.kt")
        assertFalse(
            "RoomsScreen must not render the misaligned floating 9 · 12 · 3 · 6 ruler",
            source.contains("9 · 12 · 3 · 6"),
        )
        assertTrue(
            "RoomsScreen must provide an info disclosure legend for the timeline strip",
            source.contains("SectionHeaderWithInfo("),
        )
        assertTrue(
            "RoomTimelineStrip must frame the selected hour with a rounded Stroke outline",
            source.contains("Stroke("),
        )
    }

    @Test
    fun `MonthCalendar uses non-color signifiers for NOT_COUNTED and ALL_CANCELLED days`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/components/Attendance.kt")
        assertTrue(
            "MonthCalendar must draw a dashed border for NOT_COUNTED days (greyscale accessibility)",
            source.contains("dashPathEffect"),
        )
        assertTrue(
            "MonthCalendar must draw a diagonal hairline wash for ALL_CANCELLED days",
            source.contains("DayMark.ALL_CANCELLED") && source.contains("drawLine("),
        )
    }

    @Test
    fun `BandLegend spells out Partial instead of ambiguous Part`() {
        val source = sourceOf("app/src/main/kotlin/com/attendo/ui/components/Attendance.kt")
        val legendBlock = source.substringAfter("fun BandLegend(")
            .substringBefore("fun MonthCalendar(")

        assertTrue(
            "BandLegend must label DayMark.PARTIAL as \"Partial\"",
            legendBlock.contains("""DayMark.PARTIAL to "Partial""""),
        )
        assertFalse(
            "BandLegend must not use ambiguous \"Part\" label",
            legendBlock.contains("""DayMark.PARTIAL to "Part""""),
        )
    }

    @Test
    fun `CancellationReason labels distinguish all reasons and all 3 attendance surfaces render session notes`() {
        assertEquals("Faculty cancelled", CancellationReason.FACULTY_CANCELLED.label())
        assertEquals("Holiday", CancellationReason.HOLIDAY.label())
        assertEquals("Moved", CancellationReason.RESCHEDULED.label())
        assertEquals("Cancelled", CancellationReason.OTHER.label())
        assertEquals("Cancelled", (null as CancellationReason?).label())

        val historyBlock = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/CourseDetailScreen.kt")
            .substringAfter("private fun HistoryRowItem(")
        assertTrue(
            "CourseDetailScreen HistoryRowItem must render session.note when present",
            historyBlock.contains("session.note"),
        )

        val todayRowBlock = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/DashboardScreen.kt")
            .substringAfter("private fun TodayRow(")
            .substringBefore("private fun CourseStatsRow(")
        assertTrue(
            "DashboardScreen TodayRow must render stored?.note when present",
            todayRowBlock.contains("note"),
        )

        val dayCardBlock = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/DayReviewScreen.kt")
            .substringAfter("private fun SessionCard(")
            .substringBefore("private fun SessionTimeRail(")
        assertTrue(
            "DayReviewScreen SessionCard must render stored?.note when present",
            dayCardBlock.contains("stored?.note"),
        )
    }

    @Test
    fun `time rails, casing, and pluralization stay consistent across UI screens`() {
        assertEquals("1 room", rooms(1))
        assertEquals("24 rooms", rooms(24))
        assertEquals("9 AM", hourLabel(9))
        assertEquals("12 PM", hourLabel(12))
        assertEquals("4 PM", hourLabel(16))
        assertEquals("6 PM", hourLabel(18))

        val dayReview = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/DayReviewScreen.kt")
        val timeRailBlock = dayReview.substringAfter("private fun SessionTimeRail(")
            .substringBefore("private fun StatusPill(")
        assertFalse(
            "SessionTimeRail must not mix 24h %02d:00 with AM/PM unit pills",
            timeRailBlock.contains("%02d:00"),
        )
        assertTrue(
            "SessionTimeRail must format hours with 12h AM/PM hourLabel",
            timeRailBlock.contains("hourLabel("),
        )

        val rooms = sourceOf("app/src/main/kotlin/com/attendo/ui/rooms/RoomsScreen.kt")
        assertFalse("RoomsScreen must not lowercase nonTeachingReason after a period", rooms.contains("nonTeachingReason.lowercase()"))
        assertFalse("RoomsScreen must pluralize 1 room vs N rooms", rooms.contains("\${state.roomCount} rooms."))

        val roomDetail = sourceOf("app/src/main/kotlin/com/attendo/ui/rooms/RoomDetailScreen.kt")
        assertFalse("RoomDetailScreen must not lowercase nonTeachingReason after a period", roomDetail.contains("it.lowercase()"))

        val settings = sourceOf("app/src/main/kotlin/com/attendo/ui/settings/SettingsScreen.kt")
        assertFalse("SettingsScreen must use classes(state.markedSessions) instead of hardcoded plural", settings.contains("\${state.markedSessions} classes marked"))

        val backupVm = sourceOf("app/src/main/kotlin/com/attendo/ui/settings/BackupViewModel.kt")
        assertFalse("BackupViewModel must not use awkward course(s) / class(es)", backupVm.contains("course(s)") || backupVm.contains("class(es)"))
    }

    @Test
    fun `no hardcoded Color hex literals outside ui_theme and no raw onBand colors on surface`() {
        val uiRoot = repoFile("app/src/main/kotlin/com/attendo/ui")
        val ktFiles = uiRoot.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
        assertTrue("Expected at least 50 Kotlin files in ui/", ktFiles.size >= 50)

        val hexColorRegex = Regex("""Color\s*\(\s*0x[0-9A-Fa-f]+""")
        val hexLeaks = ktFiles
            .filter { "ui/theme/" !in it.invariantSeparatorsPath }
            .flatMap { file ->
                file.readLines().mapIndexedNotNull { idx, line ->
                    if (hexColorRegex.containsMatchIn(line)) "${file.name}:${idx + 1}: ${line.trim()}" else null
                }
            }
        assertEquals("Hardcoded Color(0x...) must live only in ui/theme/", emptyList<String>(), hexLeaks)

        val rawOnBandRegex = Regex("""bands\.on(?:Full|Partial|Absent|Pending)\b""")
        val allowedFiles = setOf("Attendance.kt", "DashboardScreen.kt")
        val disallowedOnBandFiles = ktFiles
            .filter { it.name !in allowedFiles }
            .filter { rawOnBandRegex.containsMatchIn(it.readText()) }
            .map { it.name }
        assertEquals(
            "bands.onFull/onPartial/onAbsent/onPending may only be used on matching band containers",
            emptyList<String>(),
            disallowedOnBandFiles,
        )
    }

    @Test
    fun `every AlertDialog uses surface containerColor and ModalBottomSheets scroll above IME`() {
        val uiRoot = repoFile("app/src/main/kotlin/com/attendo/ui")
        val ktFiles = uiRoot.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()

        val missingSurfaceDialogs = mutableListOf<String>()
        for (file in ktFiles) {
            val text = file.readText()
            var searchFrom = 0
            while (true) {
                val idx = text.indexOf("AlertDialog(", searchFrom)
                if (idx < 0) break
                val lineNo = text.substring(0, idx).count { it == '\n' } + 1
                // Inspect the header window of AlertDialog(...) before nested body content
                val window = text.substring(idx, minOf(text.length, idx + 420))
                if (!window.contains("containerColor = MaterialTheme.colorScheme.surface")) {
                    missingSurfaceDialogs += "${file.name}:$lineNo"
                }
                searchFrom = idx + "AlertDialog(".length
            }
        }
        assertEquals(
            "Every AlertDialog must specify containerColor = MaterialTheme.colorScheme.surface",
            emptyList<String>(),
            missingSurfaceDialogs,
        )

        for (sheetPath in listOf(
            "app/src/main/kotlin/com/attendo/ui/community/PollSheet.kt",
            "app/src/main/kotlin/com/attendo/ui/community/ReportSheet.kt",
        )) {
            val sheet = sourceOf(sheetPath)
            assertTrue("$sheetPath must be vertically scrollable", sheet.contains(".verticalScroll("))
            assertTrue("$sheetPath must apply imePadding()", sheet.contains(".imePadding()"))
        }
    }

    @Test
    fun `touch targets meet 48dp minimum and haptics respect LocalReducedMotion`() {
        val attendance = sourceOf("app/src/main/kotlin/com/attendo/ui/components/Attendance.kt")
        val unitTogglesBlock = attendance.substringAfter("fun UnitToggles(")
            .substringBefore("fun MarkSwatch(")
        assertFalse("UnitToggles must not cap min height at 44.dp", unitTogglesBlock.contains("min = 44.dp"))
        assertTrue("UnitToggles must enforce >= 48.dp touch height", unitTogglesBlock.contains("min = 48.dp"))

        val dayReview = sourceOf("app/src/main/kotlin/com/attendo/ui/attendance/DayReviewScreen.kt")
        assertFalse("SessionCard overflow button must not shrink touch target to 36.dp", dayReview.contains(".size(36.dp)"))
        val segmentedBlock = dayReview.substringAfter("private fun SegmentedActionButton(")
            .substringBefore("private fun SessionMenu(")
        assertFalse("SegmentedActionButton must not cap min height at 44.dp", segmentedBlock.contains("min = 44.dp"))
        assertTrue("SegmentedActionButton must enforce >= 48.dp touch height", segmentedBlock.contains("min = 48.dp"))
        assertTrue("Split toggle in DayReviewScreen must expose stateDescription", dayReview.contains("stateDescription"))

        val uiRoot = repoFile("app/src/main/kotlin/com/attendo/ui")
        val ungatedHaptics = uiRoot.walkTopDown()
            .filter { it.isFile && it.extension == "kt" }
            .filter { it.readText().contains("performHapticFeedback(") }
            .filter { !it.readText().contains("LocalReducedMotion") }
            .map { it.name }
            .toList()
        assertEquals("Every file firing haptics must consult LocalReducedMotion", emptyList<String>(), ungatedHaptics)
    }
}
