package com.attendo.ui.attendance

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.attendo.core.engine.AttendanceEngine
import com.attendo.core.engine.CourseStats
import com.attendo.core.engine.TermTargetAdvice
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.AttendanceStart
import com.attendo.core.model.ClassSession
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.RecurringSaturdays
import com.attendo.core.model.Semester
import com.attendo.core.model.SessionPattern
import com.attendo.data.AttendanceRepository
import com.attendo.data.SemesterRepository
import com.attendo.data.SettingsStore
import com.attendo.data.Timetable
import com.attendo.data.TimetableRepository
import com.attendo.ui.container
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.LocalDate

/**
 * One semester's courses and one semester's figure.
 *
 * The tally is computed over this group's courses alone, bounded by this group's own window.
 * That is the mechanism behind "never mix semesters in one attendance calculation" — there is no
 * combined figure anywhere in this state to mix them into, because there is no such number.
 */
data class SemesterGroup(
    /** The semester, or null for the courses that belong to none. */
    val semester: Semester?,
    val courses: List<CourseStats>,
    val overall: Percent?,
    val isCurrent: Boolean,
    val courseTermAdvice: Map<Long, TermTargetAdvice> = emptyMap(),
) {
    /** "Odd semester 2026–27", or the words for a course with no term. */
    val label: String get() = semester?.label ?: "No semester"

    val subtitle: String? get() = semester?.rangeLabel

    val isEmpty: Boolean get() = courses.isEmpty()
}

data class CoursesUiState(
    val loaded: Boolean = false,
    /** The live semester's courses, or every course on an install with no semester. */
    val current: SemesterGroup? = null,
    val archived: List<Course> = emptyList(),
) {
    val active: List<CourseStats> get() = current?.courses.orEmpty()

    /**
     * Whether the empty state is true, not merely visible. The initial state
     * (`loaded = false`) has empty lists by construction — a student who already has
     * courses saw that state's empty screen for the beat the Room flows took to emit,
     * a flash of "Seed from timetable" that flipped to the real list. Not loaded is
     * not empty; the screen shows a loading pane until it knows.
     */
    val isEmpty: Boolean
        get() = loaded && active.isEmpty() && archived.isEmpty()
}

/**
 * The course list: what is being tracked, and the way in to changing it.
 *
 * Archived courses are kept apart rather than hidden. A dropped elective should stop
 * dragging the overall percentage down, but deleting it would erase a term's worth of
 * genuine record — so archiving is the ordinary act and deleting is the deliberate one.
 *
 * Attendo keeps exactly one active semester; a previous term is preserved only as an exported
 * record or backup and then cleared (see the rollover screen), so this list is a single
 * semester's courses plus the ones a student has set aside mid-term.
 */
class CoursesViewModel(
    private val attendance: AttendanceRepository,
    private val semesters: SemesterRepository,
    private val settings: SettingsStore,
    private val timetables: TimetableRepository? = null,
    private val clock: () -> LocalDate = LocalDate::now,
) : ViewModel() {

    init {
        viewModelScope.launch(Dispatchers.IO) { timetables?.ensureLoaded() }
    }

    private val settingsAndTimetable = combine(
        settings.settings,
        timetables?.timetable ?: flowOf(Timetable.EMPTY),
    ) { appSettings, loadedTimetable -> appSettings to loadedTimetable }

    val state: StateFlow<CoursesUiState> = combine(
        attendance.courses,
        attendance.patterns,
        attendance.sessions,
        semesters.current,
        settingsAndTimetable,
    ) { courses, patterns, sessions, current, (appSettings, loadedTimetable) ->
        val (archived, live) = courses.partition { it.archived }
        val start = appSettings.attendanceStart
        // Read once per emission rather than per group: the rows carry an unmarked count, and
        // a class that has not happened yet is not one of the things left to mark.
        val today = clock()
        val recurringOverride = if (timetables != null) {
            timetables.effectiveForSemester(loadedTimetable, current).recurringSaturdaySections
        } else {
            null
        }

        // Orphans sit with the live semester for the same reason they do on the dashboard: they
        // belong to no term, and a course shown in no group at all is a course a student cannot
        // find.
        val currentCourses = live.filter {
            current == null || it.semesterId == null || it.isIn(current)
        }

        CoursesUiState(
            loaded = true,
            current = group(
                semester = current,
                courses = currentCourses,
                patterns = patterns,
                sessions = sessions,
                start = start,
                overallTarget = appSettings.overallTarget,
                calendar = appSettings.effectiveCalendar(recurringOverride),
                recurringSaturdays = RecurringSaturdays.appliesTo(appSettings.section, recurringOverride),
                today = today,
                isCurrent = true,
            ),
            archived = archived,
        )
    }
        .flowOn(Dispatchers.Default)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), CoursesUiState())

    /**
     * One group's figures, each course read through that semester's own window.
     *
     * The window is the semester's, narrowed by the student's joining date where they set one —
     * so a late admission's figure is right in every semester at once, and no session is deleted
     * to make it so.
     *
     * [today] bounds the per-course unmarked counts and nothing else — see
     * [AttendanceEngine.courseStats].
     */
    private fun group(
        semester: Semester?,
        courses: List<Course>,
        patterns: List<SessionPattern>,
        sessions: List<ClassSession>,
        start: AttendanceStart,
        overallTarget: Percent,
        calendar: AcademicCalendar,
        recurringSaturdays: Boolean,
        today: LocalDate,
        isCurrent: Boolean,
    ): SemesterGroup {
        val window = start.windowIn(semester)
        val stats = AttendanceEngine.overallStats(
            courses = courses,
            sessions = sessions,
            overallTarget = overallTarget,
            window = window,
            today = today,
        )
        val termEnd = AttendanceEngine.effectiveTermEnd(calendar, semester)
        val termEnded = today.isAfter(termEnd)
        val patternsByCourse = patterns.groupBy { it.courseId }
        val sessionsByCourse = sessions.groupBy { it.courseId }
        val adviceByCourse = stats.perCourse.associate { courseStats ->
            val remaining = AttendanceEngine.remainingScheduledUnits(
                patterns = patternsByCourse[courseStats.course.id].orEmpty(),
                sessions = sessionsByCourse[courseStats.course.id].orEmpty(),
                today = today,
                calendar = calendar,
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
        return SemesterGroup(
            semester = semester,
            courses = stats.perCourse,
            overall = stats.percent,
            isCurrent = isCurrent,
            courseTermAdvice = adviceByCourse,
        )
    }

    fun setArchived(course: Course, archived: Boolean) {
        viewModelScope.launch { attendance.setArchived(course, archived) }
    }

    /** Takes every pattern and session the course ever had with it. */
    fun delete(course: Course) {
        viewModelScope.launch { attendance.deleteCourse(course) }
    }

    companion object {
        private const val STOP_TIMEOUT_MS = 5_000L

        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                CoursesViewModel(
                    container.attendance,
                    container.semesters,
                    container.settings,
                    container.timetable,
                )
            }
        }
    }
}
