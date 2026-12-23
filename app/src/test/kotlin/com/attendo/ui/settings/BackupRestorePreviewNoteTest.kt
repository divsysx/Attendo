package com.attendo.ui.settings

import com.attendo.core.backup.BackupSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate

class BackupRestorePreviewNoteTest {

    private fun summary(
        courses: Int,
        archivedCourses: Int = 0,
        patterns: Int = courses,
        sessions: Int = 0,
    ) = BackupSummary(
        exportedAt = Instant.parse("2026-09-01T10:00:00Z"),
        appVersionName = "1.0.0",
        formatVersion = 2,
        courses = courses,
        archivedCourses = archivedCourses,
        patterns = patterns,
        retiredPatterns = 0,
        sessions = sessions,
        reviewedSessions = sessions,
        cancelledSessions = 0,
        adhocSessions = 0,
        rescheduledSessions = 0,
        unitsHeld = sessions,
        unitsAttended = sessions,
        firstSession = null,
        lastSession = null,
        termStart = LocalDate.of(2026, 8, 1),
        termEnd = LocalDate.of(2026, 11, 20),
        holidays = 0,
        workingSaturdays = 0,
        section = null,
        batch = null,
    )

    @Test
    fun `null current summary warns instead of reassuring that nothing will be replaced`() {
        val note = restorePreviewCurrentDataNote(null)

        assertTrue(note.contains("Couldn't check your current data"))
        assertTrue(note.contains("replaces existing attendance records"))
        assertFalse(note.contains("No existing courses"))
    }

    @Test
    fun `genuinely empty current summary states there are no existing courses or classes`() {
        val note = restorePreviewCurrentDataNote(summary(courses = 0, patterns = 0, sessions = 0))

        assertEquals("No existing courses or classes to replace.", note)
    }

    @Test
    fun `populated current summary discloses counts, deletion, and one-step undo`() {
        val note = restorePreviewCurrentDataNote(
            summary(courses = 5, archivedCourses = 1, patterns = 5, sessions = 42),
        )

        assertTrue(note.contains("5 courses (1 archived)"))
        assertTrue(note.contains("42 classes"))
        assertTrue(note.contains("Existing records are deleted."))
        assertTrue(note.contains("undo the import once"))
    }
}
