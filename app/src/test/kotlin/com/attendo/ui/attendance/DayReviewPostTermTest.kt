package com.attendo.ui.attendance

import com.attendo.core.engine.SessionOps
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.ClassSession
import com.attendo.core.model.Course
import com.attendo.core.model.SessionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate

class DayReviewPostTermTest {

    private val termStart = LocalDate.of(2026, 7, 28)
    private val termEnd = LocalDate.of(2026, 11, 20)
    private val holiday = LocalDate.of(2026, 10, 2)
    private val saturday = LocalDate.of(2026, 10, 3)
    private val afterTermEnd = LocalDate.of(2026, 11, 21)

    private val calendar = AcademicCalendar(
        termStart = termStart,
        termEnd = termEnd,
        holidays = setOf(holiday),
    )

    private val course = Course(id = 1L, name = "Networks", code = "CN")

    @Test
    fun `dates after termEnd show Term ended copy and hide Add an extra class`() {
        val state = DayReviewUiState(
            date = afterTermEnd,
            today = afterTermEnd,
            loaded = true,
            addableCourses = listOf(course),
            calendar = calendar,
            termEnd = termEnd,
        )

        assertTrue(state.isAfterTermEnd)
        assertFalse(state.canAddExtraClass)
        assertEquals("Term ended", dayReviewEmptyTitle(isTeachingDay = false, isAfterTermEnd = true))
        val body = dayReviewEmptyBody(
            calendar = calendar,
            date = afterTermEnd,
            termEnd = termEnd,
            isTeachingDay = false,
            isAfterTermEnd = true,
        )
        assertTrue("Expected formatted termEnd date, got: $body", body.contains("Term ended on 20 Nov 2026"))
        assertTrue("Expected no classes after term end note, got: $body", body.contains("You can't add classes after this date"))
    }

    @Test
    fun `mid-term holidays and non-working Saturdays still allow Add an extra class`() {
        val holidayState = DayReviewUiState(
            date = holiday,
            today = holiday,
            loaded = true,
            addableCourses = listOf(course),
            calendar = calendar,
            termEnd = termEnd,
        )
        val saturdayState = DayReviewUiState(
            date = saturday,
            today = saturday,
            loaded = true,
            addableCourses = listOf(course),
            calendar = calendar,
            termEnd = termEnd,
        )

        assertFalse(holidayState.isAfterTermEnd)
        assertTrue(holidayState.canAddExtraClass)
        assertEquals("Not a teaching day", dayReviewEmptyTitle(isTeachingDay = false, isAfterTermEnd = false))
        assertTrue(
            dayReviewEmptyBody(calendar, holiday, termEnd, isTeachingDay = false, isAfterTermEnd = false)
                .startsWith("Holiday."),
        )

        assertFalse(saturdayState.isAfterTermEnd)
        assertTrue(saturdayState.canAddExtraClass)
        assertTrue(
            dayReviewEmptyBody(calendar, saturday, termEnd, isTeachingDay = false, isAfterTermEnd = false)
                .startsWith("Non-working Saturday."),
        )
    }

    @Test
    fun `allCaughtUpLabel lowercases relative words but preserves formatted date casing`() {
        val today = LocalDate.of(2026, 11, 20)
        assertEquals("All caught up for today", allCaughtUpLabel(today, today))
        assertEquals("All caught up for yesterday", allCaughtUpLabel(today.minusDays(1), today))
        assertEquals("All caught up for tomorrow", allCaughtUpLabel(today.plusDays(1), today))
        assertEquals("All caught up for Tue 17 Nov", allCaughtUpLabel(LocalDate.of(2026, 11, 17), today))
    }

    @Test
    fun `cancel with Something else saves trimmed optional note and leaves blank note null`() {
        val session = ClassSession(
            id = 42L,
            courseId = course.id,
            date = LocalDate.of(2026, 11, 17),
            startHour = 10,
            unitsPlanned = 2,
        )
        val now = Instant.parse("2026-11-17T06:00:00Z")

        val withReason = SessionOps.cancel(
            session = session,
            reason = CancellationReason.OTHER,
            now = now,
            note = resolvedCancelNote(cleanCancelNote("  Power outage in block B  "), session),
        )
        assertEquals(SessionStatus.CANCELLED, withReason.status)
        assertEquals(CancellationReason.OTHER, withReason.cancellationReason)
        assertEquals("Power outage in block B", withReason.note)

        val blankReason = SessionOps.cancel(
            session = session,
            reason = CancellationReason.OTHER,
            now = now,
            note = resolvedCancelNote(cleanCancelNote("   "), session),
        )
        assertEquals(SessionStatus.CANCELLED, blankReason.status)
        assertEquals(CancellationReason.OTHER, blankReason.cancellationReason)
        assertNull(blankReason.note)

        // Switching an OTHER-cancelled session to another reason or blank OTHER drops the old reason.
        assertNull(resolvedCancelNote(cleanNote = null, session = withReason))
        // Cancelling a non-OTHER session with a personal note keeps the personal note.
        val personal = session.copy(note = "Bring lab manual")
        assertEquals("Bring lab manual", resolvedCancelNote(cleanNote = null, session = personal))
    }

    @Test
    fun `CancelReasonDialog starts fresh with keyed state on every open`() {
        val source = generateSequence(java.io.File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .map { java.io.File(it, "app/src/main/kotlin/com/attendo/ui/attendance/DayReviewScreen.kt") }
            .first(java.io.File::exists)
            .readText()
        val hostBlock = source.substringAfter("private fun DayDialogHost")
            .substringBefore("private fun CancelReasonDialog")
        val dialogBlock = source.substringAfter("private fun CancelReasonDialog")
            .substringBefore("private fun ResizeDialog")

        assertTrue(
            "DayReviewScreen must increment dialogNonce on every openDialog call",
            source.contains("dialogNonce += 1"),
        )
        assertTrue(
            "DayDialogHost must pass instanceKey to CancelAll CancelReasonDialog",
            hostBlock.substringAfter("DayDialog.CancelAll").substringBefore("DayDialog.MissedAll")
                .contains("instanceKey = dialogInstanceKey"),
        )
        assertTrue(
            "DayDialogHost must pass instanceKey to single-class Cancel CancelReasonDialog",
            hostBlock.substringAfter("is DayDialog.Cancel").substringBefore("is DayDialog.Resize")
                .contains("instanceKey = dialogInstanceKey"),
        )
        assertTrue(
            "CancelReasonDialog must key otherSelected on instanceKey so reopening starts fresh",
            dialogBlock.contains("rememberSaveable(instanceKey) { mutableStateOf(false) }"),
        )
        assertTrue(
            "CancelReasonDialog must key otherNote on instanceKey so reopening starts blank",
            dialogBlock.contains("rememberSaveable(instanceKey) { mutableStateOf(\"\") }"),
        )
    }

    @Test
    fun `future day renders Still to come only in DaySummaryCard and not per SessionCard`() {
        val source = generateSequence(java.io.File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .map { java.io.File(it, "app/src/main/kotlin/com/attendo/ui/attendance/DayReviewScreen.kt") }
            .first(java.io.File::exists)
            .readText()
        val summaryBlock = source.substringAfter("internal fun DaySummaryCard")
            .substringBefore("internal fun SessionCard")
        val sessionCardBlock = source.substringAfter("internal fun SessionCard")
            .substringBefore("private fun SessionTimeRail")

        assertTrue(
            "DaySummaryCard must render the future-day notice once",
            summaryBlock.contains("Upcoming classes. Mark them on the day."),
        )
        assertFalse(
            "SessionCard must not repeat 'Upcoming classes' on every future session",
            sessionCardBlock.contains("Upcoming classes"),
        )
        assertEquals(
            "Expected exactly one 'Upcoming classes' notice in DayReviewScreen.kt",
            1,
            Regex("Upcoming classes").findAll(source).count(),
        )
    }
}
