package com.attendo.ui.attendance

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.attendo.core.backup.AttendanceCsv
import com.attendo.core.engine.AttendanceEngine
import com.attendo.core.engine.DayPlan
import com.attendo.core.engine.OverallStats
import com.attendo.core.engine.SessionGenerator
import com.attendo.core.engine.TermTargetAdvice
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.AttendanceBasis
import com.attendo.core.model.AttendanceWindow
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.Course
import com.attendo.core.model.RecurringSaturdays
import com.attendo.core.model.Semester
import com.attendo.core.update.UpdateManifest
import com.attendo.data.AppSettings
import com.attendo.data.AttendanceRepository
import com.attendo.data.BackupRepository
import com.attendo.data.DocumentStore
import com.attendo.data.SemesterRepository
import com.attendo.data.SettingsStore
import com.attendo.data.Timetable
import com.attendo.data.TimetableMigrationNotice
import com.attendo.data.TimetableMigrator
import com.attendo.data.TimetableRepository
import com.attendo.data.update.UpdateManager
import com.attendo.data.update.UpdateState
import com.attendo.ui.container
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.LocalDateTime

sealed interface DashboardCsvExportState {
    data object Idle : DashboardCsvExportState
    data object Exporting : DashboardCsvExportState
    data class Notice(val message: String, val ok: Boolean) : DashboardCsvExportState
}

data class DashboardUiState(
    val today: LocalDate = LocalDate.now(),
    /** False only for the instant before the first database emission. */
    val loaded: Boolean = false,
    val settings: AppSettings = AppSettings(),
    val overall: OverallStats? = null,
    val overallTermAdvice: TermTargetAdvice? = null,
    val courseTermAdvice: Map<Long, TermTargetAdvice> = emptyMap(),
    /** Effective end date of the active term (`min(semester.endDate, calendar.termEnd)`). */
    val termEnd: LocalDate = AcademicCalendar.DEFAULT_2026_27.termEnd,
    /** Calm quick action shown on the Dashboard while `today > termEnd` with tracked attendance. */
    val showPostTermCsvAction: Boolean = false,
    /** One-time dismissible dialog shown once per `(semesterId, termEnd)` after `termEnd`. */
    val showPostTermCsvDialog: Boolean = false,
    val postTermPromptKey: String? = null,
    /** The semester the figure above is for, or null on an install with none. */
    val semester: Semester? = null,
    /** The dates [overall] counts. Worth showing when it is not the whole semester. */
    val window: AttendanceWindow = AttendanceWindow.OPEN,
    /** Dates holding unmarked backlog classes, oldest first — today only once its classes have finished. */
    val backlog: List<LocalDate> = emptyList(),
    val todayPlan: DayPlan? = null,
    val anyCourses: Boolean = false,
    val courseById: Map<Long, Course> = emptyMap(),
) {
    val hasSomethingToday: Boolean get() = todayPlan?.hasAnything == true

    /** Hours "mark all present" would commit right now. */
    val unitsPendingToday: Int get() = todayPlan?.unitsPendingApproval ?: 0

    /**
     * What the headline percentage covers — shown only when it is narrower than the semester.
     *
     * Silence when the window is the whole semester: a line saying "counted from the start of semester"
     * under every student's figure is noise. A student counting from their joining date, or one
     * with no semester set up, is looking at something narrower than they might assume, and that
     * is worth a line.
     */
    val scopeLabel: String?
        get() = when {
            settings.attendanceStart.basis == AttendanceBasis.PERSONAL &&
                settings.attendanceStart.joinedOn != null ->
                "${semester?.label ?: "All courses"} · counted ${window.label}"

            semester != null -> null
            else -> "No semester set. All courses count."
        }
}

/**
 * The Attendance tab's landing screen.
 *
 * Everything here is derived from four tables and the settings, so the whole state is one
 * [combine] over five flows and a call into the pure engine. Nothing is cached and nothing
 * needs invalidating: marking an hour writes a row, the flow re-emits, and the percentage,
 * the advice and today's list all move together.
 *
 * ### One semester, one window
 *
 * The headline figure is the *current* semester's, read through the window the student chose —
 * which is where both Case 2 and Case 3 land on this screen. Last term's courses are still in
 * the database and still readable under Courses; they are simply not in this number, because six
 * subjects that finished in December averaged with five that started in January is not a figure
 * anybody has a use for.
 */
class DashboardViewModel(
    private val attendance: AttendanceRepository,
    private val semesters: SemesterRepository,
    private val settings: SettingsStore,
    // A null manager is a Play-installed build: its state flow never leaves Idle, so no
    // card shows and every action below is a no-op.
    private val updates: UpdateManager? = null,
    private val backup: BackupRepository? = null,
    private val documents: DocumentStore? = null,
    private val timetables: TimetableRepository? = null,
    private val timetableMigration: TimetableMigrator? = null,
    // A moment, not a date: today's classes join the backlog only after their scheduled
    // end time, so the eligibility question needs the time of day as well.
    private val clock: () -> LocalDateTime = LocalDateTime::now,
) : ViewModel() {

    /**
     * The update flow's state, exposed straight from the manager — the same flow
     * Settings follows, so the card on this screen and the one in the Updates section
     * are one truth, not two copies that could disagree. This is the screen the app
     * opens on, which makes it where a launch-time check's answer is actually seen.
     */
    val updateState: StateFlow<UpdateState> =
        updates?.state ?: MutableStateFlow(UpdateState.Idle).asStateFlow()

    /** One-time dismissible banner emitted after a mid-semester OTA timetable revision. */
    val timetableMigrationNotice: StateFlow<TimetableMigrationNotice?> =
        timetableMigration?.migrationNotice ?: MutableStateFlow<TimetableMigrationNotice?>(null).asStateFlow()

    private val _csvExportState = MutableStateFlow<DashboardCsvExportState>(DashboardCsvExportState.Idle)
    val csvExportState: StateFlow<DashboardCsvExportState> = _csvExportState.asStateFlow()

    private val settingsAndPrompt = combine(
        settings.settings,
        settings.postTermCsvPromptDismissedKey,
        timetables?.timetable ?: MutableStateFlow(Timetable.EMPTY).asStateFlow(),
    ) { appSettings, dismissedPromptKey, loadedTimetable ->
        Triple(appSettings, dismissedPromptKey, loadedTimetable)
    }

    val state: StateFlow<DashboardUiState> = combine(
        attendance.activeCourses,
        attendance.activePatterns,
        attendance.activeSessions,
        settingsAndPrompt,
        semesters.current,
    ) { courses, patterns, sessions, (appSettings, dismissedPromptKey, loadedTimetable), semester ->
        val now = clock()
        val today = now.toLocalDate()
        val effectiveTimetable = if (timetables != null) {
            timetables.effectiveForSemester(loadedTimetable, semester)
        } else {
            loadedTimetable
        }
        val recurringOverride = effectiveTimetable.recurringSaturdaySections
        // Orphans — courses with no semester — are counted with the live one. They are the
        // hand-added course and the pre-semesters install, and they belong to no term, so
        // leaving them out would make a student's own courses silently vanish from their
        // percentage. The window still bounds them by date, so nothing outside the term counts.
        val active = courses.filter { semester == null || it.semesterId == null || it.isIn(semester) }
        val activeIds = active.mapTo(mutableSetOf()) { it.id }
        val activePatterns = patterns.filter { it.courseId in activeIds }
        val ownSessions = sessions.filter { it.courseId in activeIds }
        val window = appSettings.attendanceStart.windowIn(semester)
        val effectiveCalendar = appSettings.effectiveCalendar(recurringOverride)
        val recurringSaturdays = RecurringSaturdays.appliesTo(appSettings.section, recurringOverride)
        val termEnd = AttendanceEngine.effectiveTermEnd(effectiveCalendar, semester)
        val termEnded = today.isAfter(termEnd)

        val overall = AttendanceEngine.overallStats(
            courses = active,
            sessions = ownSessions,
            overallTarget = appSettings.overallTarget,
            window = window,
            // Bounds the "N to mark" counts under each course to classes that have
            // actually happened. A future session the student marked in a what-if and then
            // unmarked is still sitting there SCHEDULED, and it is not review work.
            today = today,
        )

        val overallRemaining = AttendanceEngine.remainingScheduledUnits(
            patterns = activePatterns,
            sessions = ownSessions,
            today = today,
            calendar = effectiveCalendar,
            semester = semester,
            window = window,
            recurringSaturdays = recurringSaturdays,
        )
        val overallTermAdvice = AttendanceEngine.adviseForTerm(
            advice = overall.target,
            remainingScheduledUnits = overallRemaining,
            termEnded = termEnded,
        )

        val patternsByCourse = activePatterns.groupBy { it.courseId }
        val sessionsByCourse = ownSessions.groupBy { it.courseId }
        val courseTermAdvice = overall.perCourse.associate { courseStats ->
            val remaining = AttendanceEngine.remainingScheduledUnits(
                patterns = patternsByCourse[courseStats.course.id].orEmpty(),
                sessions = sessionsByCourse[courseStats.course.id].orEmpty(),
                today = today,
                calendar = effectiveCalendar,
                semester = semester,
                window = window,
                recurringSaturdays = recurringSaturdays,
            )
            courseStats.course.id to AttendanceEngine.adviseForTerm(
                advice = courseStats.target,
                remainingScheduledUnits = remaining,
                termEnded = termEnded,
            )
        }

        val hasTrackedAttendance = overall.tally.unitsHeld > 0
        val promptKey = postTermPromptKey(semester, termEnd)
        val showPostTermCsvAction = shouldShowPostTermCsvAction(
            today = today,
            termEnd = termEnd,
            hasTrackedAttendance = hasTrackedAttendance,
        )
        val showPostTermCsvDialog = shouldShowPostTermCsvDialog(
            today = today,
            termEnd = termEnd,
            hasTrackedAttendance = hasTrackedAttendance,
            promptKey = promptKey,
            dismissedKey = dismissedPromptKey,
        )

        DashboardUiState(
            today = today,
            loaded = true,
            settings = appSettings,
            overall = overall,
            overallTermAdvice = overallTermAdvice,
            courseTermAdvice = courseTermAdvice,
            termEnd = termEnd,
            showPostTermCsvAction = showPostTermCsvAction,
            showPostTermCsvDialog = showPostTermCsvDialog,
            postTermPromptKey = promptKey,
            semester = semester,
            window = window,
            // Windowed as well, because the backlog is a list of things to do. Classes held
            // before a student joined are not theirs to mark, and asking them to review three
            // weeks they were not enrolled for would be a queue that never empties.
            backlog = AttendanceEngine.daysAwaitingReview(ownSessions, now, window),
            todayPlan = SessionGenerator.dayPlan(
                date = today,
                patterns = activePatterns,
                existing = ownSessions,
                calendar = effectiveCalendar,
                semester = semester,
            ),
            anyCourses = active.isNotEmpty(),
            courseById = active.associateBy { it.id },
        )
    }
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), DashboardUiState())

    init {
        // Safe to run on every open — see AttendanceRepository.syncSessions. This is the
        // only place it is called from, so the sessions table catches up with the timetable
        // the moment the app is opened, however many days have been missed.
        viewModelScope.launch(Dispatchers.IO) {
            val repo = timetables
            val recurringOverride = if (repo != null) {
                val loaded = repo.ensureLoaded()
                val activeSemester = semesters.currentSemester()
                repo.effectiveForSemester(loaded, activeSemester).recurringSaturdaySections
            } else {
                null
            }
            attendance.syncSessions(
                settings.current.effectiveCalendar(recurringOverride),
                clock().toLocalDate(),
            )
        }
    }

    private suspend fun activeEffectiveCalendar(): AcademicCalendar {
        val repo = timetables ?: return settings.current.effectiveCalendar
        val loaded = repo.ensureLoaded()
        val activeSemester = state.value.semester ?: semesters.currentSemester()
        val recurringOverride = repo.effectiveForSemester(loaded, activeSemester).recurringSaturdaySections
        return settings.current.effectiveCalendar(recurringOverride)
    }

    /** The one-tap path: everything today, marked fully attended. */
    fun approveToday() {
        viewModelScope.launch {
            attendance.approveDay(clock().toLocalDate(), activeEffectiveCalendar())
        }
    }

    /**
     * The whole backlog in one stroke: every class still unmarked from the oldest pending
     * date to the newest, recorded as missed.
     *
     * The range is the backlog's own span rather than "everything before today", so a day
     * in the middle that is already fully marked contributes nothing — but nothing outside
     * the student's window can be swept in either, because the backlog itself is windowed.
     * Only backlog-*eligible* classes are touched: a class still running or still to come
     * today is left for the day's own card — see [AttendanceRepository.markBacklogAbsent].
     */
    fun markBacklogAbsent() {
        val dates = state.value.backlog
        if (dates.isEmpty()) return
        viewModelScope.launch {
            attendance.markBacklogAbsent(dates.first(), dates.last(), activeEffectiveCalendar(), clock())
        }
    }

    /** The whole backlog in one stroke: every still-unmarked eligible class cancelled with [reason]. */
    fun cancelBacklog(reason: CancellationReason) {
        val dates = state.value.backlog
        if (dates.isEmpty()) return
        viewModelScope.launch {
            attendance.cancelBacklog(dates.first(), dates.last(), reason, activeEffectiveCalendar(), clock())
        }
    }

    // The update card's actions. Each is one call into the manager, which owns everything
    // from here — the same calls the Updates section in Settings makes, against the same
    // state, so a download started on this screen is the download continued there.
    /** Starts downloading the offered update. */
    fun downloadUpdate(manifest: UpdateManifest) = updates?.download(manifest)

    fun cancelUpdateDownload() = updates?.cancelDownload()

    /** Hands the verified APK to Android's installer — which then asks the student. */
    fun installUpdate() = updates?.install()

    /** "Not now": remembered against this version, so it is not re-offered unprompted. */
    fun dismissUpdate() = updates?.dismiss()

    /** Persists dismissal of the one-time mid-semester timetable revision banner. */
    fun dismissTimetableMigrationNotice() {
        val notice = timetableMigrationNotice.value ?: return
        timetableMigration?.dismissNotice(notice.sequence)
    }

    /** Persists dismissal of the one-time post-semester CSV export prompt for the active term. */
    fun dismissPostTermCsvPrompt() {
        val key = state.value.postTermPromptKey ?: return
        settings.dismissPostTermCsvPrompt(key)
    }

    fun suggestedCsvFileName(): String =
        backup?.suggestedCsvFileName() ?: AttendanceCsv.suggestedFileName(clock().toLocalDate())

    fun exportCsv(target: Uri) {
        val backupRepo = backup ?: return
        val documentStore = documents ?: return
        if (_csvExportState.value is DashboardCsvExportState.Exporting) return
        _csvExportState.value = DashboardCsvExportState.Exporting
        viewModelScope.launch {
            val result = runCatching {
                val semester = state.value.semester ?: semesters.currentSemester()
                val csv = backupRepo.exportSemesterAttendanceCsv(semester)
                documentStore.write(target, csv)
                documentStore.displayName(target)
            }
            _csvExportState.value = result.fold(
                onSuccess = { name ->
                    DashboardCsvExportState.Notice(
                        message = "Saved to ${name ?: "the file you chose"}.",
                        ok = true,
                    )
                },
                onFailure = { failure ->
                    val detail = failure.message?.trim()?.ifBlank { null }
                        ?: (failure::class.simpleName ?: "")
                    DashboardCsvExportState.Notice(
                        message = "Couldn't save the CSV. $detail",
                        ok = false,
                    )
                },
            )
        }
    }

    fun dismissCsvNotice() {
        _csvExportState.value = DashboardCsvExportState.Idle
    }

    companion object {
        private const val STOP_TIMEOUT_MS = 5_000L

        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                DashboardViewModel(
                    attendance = container.attendance,
                    semesters = container.semesters,
                    settings = container.settings,
                    updates = container.updates,
                    backup = container.backup,
                    documents = container.documents,
                    timetables = container.timetable,
                    timetableMigration = container.timetableMigration,
                )
            }
        }
    }
}
