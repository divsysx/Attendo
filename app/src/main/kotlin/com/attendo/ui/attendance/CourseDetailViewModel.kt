package com.attendo.ui.attendance

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.attendo.core.data.SectionSeeder
import com.attendo.core.engine.AttendanceEngine
import com.attendo.core.engine.CalendarBuilder
import com.attendo.core.engine.CourseHistory
import com.attendo.core.engine.CourseStats
import com.attendo.core.engine.HistoryMonth
import com.attendo.core.engine.MonthGrid
import com.attendo.core.engine.RoomAvailability
import com.attendo.core.engine.TermTargetAdvice
import com.attendo.core.model.AttendanceWindow
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.RecurringSaturdays
import com.attendo.core.model.Semester
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern
import com.attendo.data.AttendanceRepository
import com.attendo.data.SemesterRepository
import com.attendo.data.SettingsStore
import com.attendo.data.Timetable
import com.attendo.data.TimetableRepository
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
import java.time.YearMonth

data class CourseDetailUiState(
    val loaded: Boolean = false,
    val course: Course? = null,
    val stats: CourseStats? = null,
    val patterns: List<SessionPattern> = emptyList(),
    val month: YearMonth = YearMonth.now(),
    val grid: MonthGrid? = null,
    val history: List<HistoryMonth> = emptyList(),
    val today: LocalDate = LocalDate.now(),
    /** The semester this course is taught in, or null for one that belongs to none. */
    val semester: Semester? = null,
    /** The dates counted. Everything outside it is shown greyed and left out of the figure. */
    val window: AttendanceWindow = AttendanceWindow.OPEN,
    /** Where the percentage lands if every remaining class is attended, or none is. */
    val ifAllAttended: Percent? = null,
    val ifAllMissed: Percent? = null,
    val remainingUnits: Int = 0,
    val termAdvice: TermTargetAdvice? = null,
    /** Expanded faculty names resolved from the active timetable, empty for manual/unmatched courses. */
    val instructors: List<String> = emptyList(),
) {
    /** True once the course has been deleted from under us — the screen should pop. */
    val missing: Boolean get() = loaded && course == null

    /** Formatted instructor metadata line, or null when no timetable faculty matches this course. */
    val instructorsLabel: String?
        get() = instructors.takeIf { it.isNotEmpty() }?.joinToString(" & ")

    /**
     * What the figure covers, when it is not simply "this course".
     *
     * A finished semester's course says so, because a percentage with no term attached invites
     * the reader to think it is current. A live course inside an open window says nothing.
     */
    val scopeLabel: String?
        get() = when {
            semester?.archived == true -> "${semester.label} · Archived · Excluded from attendance"
            semester != null && window != semester.window -> "Counted ${window.label}"
            else -> null
        }
}

/**
 * One subject: the number, the month, and the log.
 *
 * The projections are the reason this screen exists rather than just a bigger dashboard
 * row. "73%" tells a student where they are; "attend everything left and you finish at
 * 84%" tells them whether it is worth trying.
 *
 * The figure is read through the same window as the list that led here — the course's semester,
 * narrowed by the student's joining date if they set one. A detail screen that disagreed with the
 * row above it would make both numbers worthless, and this is the only reason it knows about
 * semesters at all.
 */
class CourseDetailViewModel(
    private val attendance: AttendanceRepository,
    private val semesters: SemesterRepository,
    private val settings: SettingsStore,
    private val courseId: Long,
    private val timetables: TimetableRepository? = null,
    private val clock: () -> LocalDate = LocalDate::now,
) : ViewModel() {

    private val month = MutableStateFlow(YearMonth.from(clock()))

    init {
        viewModelScope.launch { timetables?.ensureLoaded() }
    }

    /**
     * Settings, semester list, and reactive timetable folded together so [state] stays on a
     * typed 5-way [combine].
     */
    private val context = combine(
        settings.settings,
        semesters.semesters,
        timetables?.timetable ?: MutableStateFlow(Timetable.EMPTY).asStateFlow(),
    ) { appSettings, all, loadedTimetable ->
        Triple(appSettings, all, loadedTimetable)
    }

    val state: StateFlow<CourseDetailUiState> = combine(
        month,
        attendance.course(courseId),
        attendance.sessionsForCourse(courseId),
        attendance.patternsForCourse(courseId),
        context,
    ) { shownMonth, course, sessions, patterns, (appSettings, allSemesters, loadedTimetable) ->
        if (course == null) {
            return@combine CourseDetailUiState(loaded = true, month = shownMonth)
        }

        val semester = course.semesterId?.let { id -> allSemesters.firstOrNull { it.id == id } }
        val window = appSettings.attendanceStart.windowIn(semester)
        val today = clock()
        // `today` bounds the unmarked count alone: this screen tells the student how many
        // classes still need marking, and a future one they tried a what-if on is not among
        // them. Every figure on the screen is otherwise unchanged by it.
        val stats = AttendanceEngine.courseStats(course, sessions, window, today)
        val recurringOverride = loadedTimetable.recurringSaturdaySections
        val effectiveCalendar = appSettings.effectiveCalendar(recurringOverride)
        val recurringSaturdays = RecurringSaturdays.appliesTo(appSettings.section, recurringOverride)
        val termEnd = AttendanceEngine.effectiveTermEnd(effectiveCalendar, semester)
        // Remaining unreviewed/future scheduled hours through min(semester.endDate, calendar.termEnd).
        val remaining = AttendanceEngine.remainingScheduledUnits(
            patterns = patterns,
            sessions = sessions,
            today = today,
            calendar = effectiveCalendar,
            semester = semester,
            window = window,
            recurringSaturdays = recurringSaturdays,
        )
        val termAdvice = AttendanceEngine.adviseForTerm(
            advice = stats.target,
            remainingScheduledUnits = remaining,
            termEnded = today.isAfter(termEnd),
        )
        val instructors = resolveInstructors(
            courseCode = course.code,
            section = appSettings.section,
            batch = appSettings.batch,
            timetable = loadedTimetable,
        )

        CourseDetailUiState(
            loaded = true,
            course = course,
            stats = stats,
            patterns = patterns.sortedWith(compareBy({ it.dayOfWeek }, { it.startHour })),
            month = shownMonth,
            grid = CalendarBuilder.monthGrid(shownMonth, sessions, courseId, window = window, today = today),
            // `today` bounds the history list to what has happened: a future SCHEDULED row
            // is an upcoming class, not one awaiting review, so it must not show as "To mark".
            // The tally-driving figures above still use the full `sessions`, so a future row
            // a what-if turned HELD still counts in the projections — only the audit list is
            // narrowed.
            history = CourseHistory.monthsFor(sessions, courseId, today = today),
            today = today,
            semester = semester,
            window = window,
            ifAllAttended = AttendanceEngine.projectIfAllAttended(stats.tally, remaining),
            ifAllMissed = AttendanceEngine.projectIfAllMissed(stats.tally, remaining),
            remainingUnits = remaining,
            termAdvice = termAdvice,
            instructors = instructors,
        )
    }
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), CourseDetailUiState())

    fun showMonth(target: YearMonth) {
        month.value = target
    }

    fun previousMonth() {
        month.value = month.value.minusMonths(1)
    }

    fun nextMonth() {
        month.value = month.value.plusMonths(1)
    }

    fun setTarget(percent: Percent) {
        val course = state.value.course ?: return
        viewModelScope.launch {
            attendance.updateCourse(course.copy(targetPercent = percent))
        }
    }

    fun setArchived(archived: Boolean) {
        val course = state.value.course ?: return
        viewModelScope.launch { attendance.setArchived(course, archived) }
    }

    companion object {
        private const val STOP_TIMEOUT_MS = 5_000L
        private val TUTORIAL_TAG = Regex("-T$", RegexOption.IGNORE_CASE)

        /**
         * Resolves expanded faculty names for [courseCode] from the active [timetable], matching
         * the student's [section], [batch], and theory/lab/tutorial part (consistent with
         * [SectionSeeder]). Returns an empty list for manual/custom courses with no timetable match.
         */
        internal fun resolveInstructors(
            courseCode: String,
            section: String?,
            batch: String?,
            timetable: Timetable,
        ): List<String> {
            if (!timetable.isLoaded || timetable.bookings.isEmpty()) return emptyList()
            val trimmedCode = courseCode.trim()
            if (trimmedCode.isEmpty()) return emptyList()

            val targetPart = when {
                trimmedCode.endsWith(" Lab", ignoreCase = true) -> CoursePart.LAB
                trimmedCode.endsWith(" Tutorial", ignoreCase = true) -> CoursePart.TUTORIAL
                else -> CoursePart.THEORY
            }
            val bareCode = when (targetPart) {
                CoursePart.LAB -> trimmedCode.dropLast(" Lab".length).trim()
                CoursePart.TUTORIAL -> trimmedCode.dropLast(" Tutorial".length).trim()
                CoursePart.THEORY -> trimmedCode
            }

            val trimmedSection = section?.trim()?.takeIf { it.isNotEmpty() } ?: return emptyList()
            val sectionBookings = RoomAvailability.forSection(timetable.bookings, trimmedSection)
            if (sectionBookings.isEmpty()) return emptyList()

            val subjectMatches = sectionBookings.filter { booking ->
                val bookingBase = SectionSeeder.baseCode(
                    subject = booking.subject,
                    subjects = timetable.subjects,
                    stemExceptions = timetable.stemExceptions,
                )
                bookingBase.equals(bareCode, ignoreCase = true) && partOf(booking) == targetPart
            }
            if (subjectMatches.isEmpty()) return emptyList()

            val batchFiltered = filterForBatch(subjectMatches, batch?.trim()?.takeIf { it.isNotEmpty() })
            val expanded = LinkedHashSet<String>()
            for (booking in batchFiltered) {
                val rawFaculty = booking.faculty?.trim()?.takeIf { it.isNotEmpty() } ?: continue
                timetable.faculty.namesOf(rawFaculty)
                    .map { it.trim() }
                    .filter { it.isNotEmpty() }
                    .forEach { expanded += it }
            }
            return expanded.toList()
        }

        private enum class CoursePart { THEORY, LAB, TUTORIAL }

        private fun partOf(booking: com.attendo.core.model.RoomBooking): CoursePart = when {
            booking.kind == SessionKind.PRACTICAL -> CoursePart.LAB
            booking.kind == SessionKind.TUTORIAL -> CoursePart.TUTORIAL
            TUTORIAL_TAG.containsMatchIn(booking.subject) -> CoursePart.TUTORIAL
            else -> CoursePart.THEORY
        }

        private fun filterForBatch(
            rows: List<com.attendo.core.model.RoomBooking>,
            batch: String?,
        ): List<com.attendo.core.model.RoomBooking> {
            if (batch == null) return rows
            val labels = rows.mapNotNull { it.batch }.distinct()
            if (labels.isEmpty()) return rows
            return if (labels.any { it.equals(batch, ignoreCase = true) }) {
                rows.filter { it.batch == null || it.batch.equals(batch, ignoreCase = true) }
            } else {
                rows
            }
        }

        fun factory(courseId: Long): ViewModelProvider.Factory = viewModelFactory {
            initializer {
                CourseDetailViewModel(
                    attendance = container.attendance,
                    semesters = container.semesters,
                    settings = container.settings,
                    courseId = courseId,
                    timetables = container.timetable,
                )
            }
        }
    }
}
