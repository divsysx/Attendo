package com.attendo.core.backup

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class CourseInstructorBackupTest {

    @Test
    fun `course instructor survives backup encode and decode round-trip`() {
        val base = BackupFixtures.snapshot()
        val updatedCourses = base.courses.mapIndexed { idx, course ->
            if (idx == 0) course.copy(instructor = "  Dr. Meera Nair  ")
            else course.copy(instructor = null)
        }
        val snapshot = base.copy(courses = updatedCourses)

        val encoded = BackupCodec.encode(
            snapshot = snapshot,
            appVersionName = "1.3",
            appVersionCode = 4,
            exportedAt = Instant.parse("2026-12-26T10:00:00Z"),
        )
        val decoded = BackupCodec.decode(encoded)

        assertTrue("expected Ok, got $decoded", decoded is BackupReadResult.Ok)
        val restored = (decoded as BackupReadResult.Ok).backup.snapshot
        val targetCode = updatedCourses[0].code
        val otherCode = updatedCourses[1].code
        assertEquals("Dr. Meera Nair", restored.courses.first { it.code == targetCode }.instructor)
        assertNull(restored.courses.first { it.code == otherCode }.instructor)
    }

    @Test
    fun `csv export includes instructor column and neutralizes formula triggers`() {
        val base = BackupFixtures.snapshot()
        val updatedCourses = base.courses.mapIndexed { idx, course ->
            if (idx == 0) course.copy(instructor = "=CMD|'/C calc'!A0")
            else course.copy(instructor = "Dr. Rao, PhD")
        }
        val csv = AttendanceCsv.export(base.copy(courses = updatedCourses))
        val lines = csv.trimEnd('\n').lines()
        assertTrue(lines.first().endsWith(",note,instructor"))
        assertTrue(
            "expected formula trigger in instructor to be neutralized",
            csv.contains("'=CMD|'/C calc'!A0"),
        )
        assertTrue(
            "expected comma in instructor to be quoted",
            csv.contains("\"Dr. Rao, PhD\""),
        )
    }
}
