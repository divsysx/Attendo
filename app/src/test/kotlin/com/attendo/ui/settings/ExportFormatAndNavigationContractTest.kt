package com.attendo.ui.settings

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Verifies explicit file-format labels across RolloverGate and BackupScreen, PDF export wiring
 * in Data & backup, and tappable course navigation from DayReviewScreen to CourseDetailScreen.
 */
class ExportFormatAndNavigationContractTest {

    @Test
    fun `RolloverGate labels all three exports with explicit PDF, CSV, and JSON formats`() {
        val gate = source("app/src/main/kotlin/com/attendo/ui/rollover/RolloverGate.kt")
        assertTrue(
            "RolloverGate must label PDF export explicitly",
            gate.contains("Export semester record (PDF)"),
        )
        assertTrue(
            "RolloverGate must label CSV export explicitly",
            gate.contains("Export attendance (CSV)") || gate.contains("Export attendance CSV"),
        )
        assertTrue(
            "RolloverGate must label JSON backup export explicitly",
            gate.contains("Export full backup (JSON)"),
        )
    }

    @Test
    fun `BackupScreen labels JSON backup actions and includes PDF semester record export`() {
        val backupScreen = source("app/src/main/kotlin/com/attendo/ui/settings/BackupScreen.kt")
        assertTrue(
            "BackupScreen must label JSON backup export explicitly",
            backupScreen.contains("Export backup (JSON)"),
        )
        assertTrue(
            "BackupScreen must label JSON backup import explicitly",
            backupScreen.contains("Import backup (JSON)"),
        )
        assertTrue(
            "BackupScreen must expose Export semester record (PDF)",
            backupScreen.contains("Export semester record (PDF)"),
        )
        assertTrue(
            "BackupScreen must wire PDF export to BackupViewModel.exportPdf",
            backupScreen.contains("viewModel.exportPdf("),
        )
    }

    @Test
    fun `BackupViewModel reuses RolloverRepository and SemesterRecordPdf without duplicating PDF rendering`() {
        val vm = source("app/src/main/kotlin/com/attendo/ui/settings/BackupViewModel.kt")
        assertTrue("BackupViewModel must delegate PDF snapshot to RolloverRepository", vm.contains("snapshotFor("))
        assertTrue("BackupViewModel must delegate PDF bytes to SemesterRecordPdf", vm.contains("SemesterRecordPdf.export("))
    }

    @Test
    fun `DayReviewScreen course header opens CourseDetailScreen via AttendoApp without interfering with actions`() {
        val dayReview = source("app/src/main/kotlin/com/attendo/ui/attendance/DayReviewScreen.kt")
        val app = source("app/src/main/kotlin/com/attendo/ui/AttendoApp.kt")
        assertTrue(
            "DayReviewScreen must accept an onOpenCourse callback",
            dayReview.contains("onOpenCourse: (Long) -> Unit"),
        )
        assertTrue(
            "SessionCard must trigger onOpenCourse for the session's courseId",
            dayReview.contains("onOpenCourse(row.courseId)") || dayReview.contains("onOpenCourse = { onOpenCourse(row.courseId) }"),
        )
        assertTrue(
            "AttendoApp must wire DayReviewScreen onOpenCourse to Routes.course(id)",
            app.substringAfter("DayReviewScreen(").substringBefore(")")
                .contains("onOpenCourse") &&
                app.substringAfter("DayReviewScreen(").substringBefore(")")
                    .contains("Routes.course("),
        )
    }

    private fun source(relative: String): FileContent {
        val file = generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .map { File(it, relative) }
            .first(File::exists)
        return file.readText()
    }
}

private typealias FileContent = String
