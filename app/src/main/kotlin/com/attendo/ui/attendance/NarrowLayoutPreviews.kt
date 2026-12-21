package com.attendo.ui.attendance

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.attendo.core.engine.AttendanceEngine
import com.attendo.core.engine.CourseStats
import com.attendo.core.engine.DayAttendance
import com.attendo.core.engine.DayMark
import com.attendo.core.engine.DayPlan
import com.attendo.core.engine.OverallStats
import com.attendo.core.engine.Tally
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.ClassSession
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionStatus
import com.attendo.core.model.UnitMask
import com.attendo.data.AppSettings
import com.attendo.ui.AttendoIcons
import com.attendo.ui.components.AttendoTopBar
import com.attendo.ui.shortLabel
import com.attendo.ui.theme.AttendoTheme
import java.time.Instant
import java.time.LocalDate

private val previewTermEnd = LocalDate.of(2026, 11, 20)
private val previewPostTerm = LocalDate.of(2026, 12, 22)
private val previewSemester = Semester(
    id = 1L,
    year = 2026,
    type = SemesterType.ODD,
    startDate = LocalDate.of(2026, 7, 28),
    endDate = previewTermEnd,
)
private val previewTarget = Percent.ofBasisPoints(8000)

private fun previewDashboardState(): DashboardUiState {
    val courses = listOf(
        Course(
            id = 1L,
            name = "Environmental Science: Theory into Practice-II",
            code = "EVS-2",
            targetPercent = previewTarget,
        ),
        Course(
            id = 2L,
            name = "Electronic Devices and Circuits",
            code = "EDC",
            targetPercent = previewTarget,
        ),
        Course(
            id = 3L,
            name = "Electronic Devices and Circuits Lab",
            code = "EDC Lab",
            targetPercent = previewTarget,
        ),
        Course(
            id = 4L,
            name = "Probability and Statistics for Computer Science Lab",
            code = "PSCS Lab",
            targetPercent = previewTarget,
        ),
    )
    val tallies = listOf(
        Tally(10, 16),
        Tally(18, 26),
        Tally(16, 18),
        Tally(24, 30),
    )
    val perCourse = courses.zip(tallies).map { (course, tally) ->
        CourseStats(
            course = course,
            tally = tally,
            sessionsHeld = tally.unitsHeld / 2,
            sessionsCancelled = 0,
            sessionsAwaitingReview = 0,
            sessionsPartial = 0,
            target = AttendanceEngine.advise(tally, course.targetPercent),
        )
    }
    val overallTally = Tally(68, 90)
    val overall = OverallStats(
        tally = overallTally,
        target = AttendanceEngine.advise(overallTally, previewTarget),
        perCourse = perCourse,
    )
    val overallAdvice = AttendanceEngine.adviseForTerm(
        tally = overallTally,
        target = previewTarget,
        remainingScheduledUnits = 0,
        today = previewPostTerm,
        termEnd = previewTermEnd,
    )
    val courseAdvice = perCourse.associate { stats ->
        stats.course.id to AttendanceEngine.adviseForTerm(
            tally = stats.tally,
            target = stats.course.targetPercent,
            remainingScheduledUnits = 0,
            today = previewPostTerm,
            termEnd = previewTermEnd,
        )
    }
    return DashboardUiState(
        today = previewPostTerm,
        loaded = true,
        settings = AppSettings(displayName = "Divyansh", section = "2nd Yr ECE-A", overallTarget = previewTarget),
        overall = overall,
        overallTermAdvice = overallAdvice,
        courseTermAdvice = courseAdvice,
        termEnd = previewTermEnd,
        showPostTermCsvAction = true,
        semester = previewSemester,
        anyCourses = true,
        courseById = courses.associateBy { it.id },
    )
}

@Composable
private fun DashboardPreviewSurface(darkTheme: Boolean) {
    val state = previewDashboardState()
    AttendoTheme(darkTheme = darkTheme) {
        Surface(color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize()) {
                AttendoTopBar(
                    title = state.settings.greeting,
                    subtitle = dashboardTopBarSubtitle(state.today, state.semester, state.settings.section),
                    actions = {
                        IconButton(onClick = {}) {
                            Icon(AttendoIcons.School, contentDescription = "Courses")
                        }
                        IconButton(onClick = {}) {
                            Icon(Icons.Filled.Settings, contentDescription = "Settings")
                        }
                    },
                )
                DashboardContent(
                    state = state,
                    listState = rememberLazyListState(),
                    onApproveToday = {},
                    onOpenDay = {},
                    onOpenCourse = {},
                    onExportCsv = {},
                    onMarkBacklogAbsent = {},
                    onOpenBulkCancel = {},
                )
            }
        }
    }
}

@Preview(name = "Dashboard 360dp Dark", widthDp = 360, heightDp = 780)
@Composable
private fun DashboardNarrowDarkPreview() = DashboardPreviewSurface(darkTheme = true)

@Preview(name = "Dashboard 360dp 1.3x Light", widthDp = 360, heightDp = 780, fontScale = 1.3f)
@Composable
private fun DashboardNarrowLargeFontLightPreview() = DashboardPreviewSurface(darkTheme = false)

@Composable
private fun DayReviewPreviewSurface(darkTheme: Boolean) {
    val date = LocalDate.of(2026, 11, 17)
    val today = LocalDate.of(2026, 11, 20)
    val courses = listOf(
        Course(id = 1L, name = "Environmental Science: Theory into Practice-II", code = "EVS-2"),
        Course(id = 2L, name = "Network Analysis and Synthesis Lab", code = "NAS Lab"),
    )
    val pendingSession = ClassSession(
        id = 10L,
        courseId = 1L,
        date = date,
        startHour = 10,
        unitsPlanned = 2,
        unitsMask = UnitMask.allPresent(2),
        status = SessionStatus.SCHEDULED,
        kind = SessionKind.LECTURE,
        room = "Room 304",
    )
    val cancelledSession = ClassSession(
        id = 11L,
        courseId = 2L,
        date = date,
        startHour = 16,
        unitsPlanned = 2,
        unitsMask = UnitMask.NONE,
        status = SessionStatus.CANCELLED,
        cancellationReason = CancellationReason.OTHER,
        kind = SessionKind.PRACTICAL,
        room = "ECE Lab 2",
        note = "Lab equipment maintenance in block B",
        approvedAt = Instant.parse("2026-11-17T08:00:00Z"),
    )
    val rows = listOf(DayRow.Stored(pendingSession), DayRow.Stored(cancelledSession))
    val state = DayReviewUiState(
        date = date,
        today = today,
        loaded = true,
        plan = DayPlan(
            date = date,
            stored = listOf(pendingSession, cancelledSession),
            missing = emptyList(),
            isTeachingDay = true,
        ),
        rows = rows,
        day = DayAttendance(
            date = date,
            mark = DayMark.AWAITING_REVIEW,
            tally = Tally(0, 0),
            unitsAwaitingReview = 2,
            unitsCancelled = 2,
            sessions = listOf(pendingSession, cancelledSession),
        ),
        courseById = courses.associateBy { it.id },
        addableCourses = courses,
        termEnd = previewTermEnd,
    )
    AttendoTheme(darkTheme = darkTheme) {
        Surface(color = MaterialTheme.colorScheme.background) {
            Column(Modifier.fillMaxSize()) {
                AttendoTopBar(
                    title = state.date.shortLabel(),
                    subtitle = "Tuesday, 17 November",
                    onBack = {},
                )
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    item {
                        DaySummaryCard(
                            state = state,
                            onApproveAll = {},
                            onMarkAllAbsent = {},
                            onCancelAll = {},
                        )
                    }
                    items(rows, key = { it.key }) { row ->
                        SessionCard(
                            row = row,
                            code = state.codeOf(row.courseId),
                            name = state.nameOf(row.courseId),
                            isFuture = false,
                            onToggleUnit = {},
                            onApprove = {},
                            onAbsent = {},
                            onCancel = {},
                            onReopen = {},
                            onDialog = {},
                            onDelete = {},
                        )
                    }
                }
            }
        }
    }
}

@Preview(name = "DayReview 360dp Dark", widthDp = 360, heightDp = 780)
@Composable
private fun DayReviewNarrowDarkPreview() = DayReviewPreviewSurface(darkTheme = true)

@Preview(name = "DayReview 360dp 1.3x Light", widthDp = 360, heightDp = 780, fontScale = 1.3f)
@Composable
private fun DayReviewNarrowLargeFontLightPreview() = DayReviewPreviewSurface(darkTheme = false)
