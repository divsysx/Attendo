package com.attendo.ui.attendance

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.attendo.core.data.SeedClash
import com.attendo.core.data.SeedPlan
import com.attendo.core.data.SeedProposal
import com.attendo.core.data.SectionSeeder
import com.attendo.core.data.TimetableMigration
import com.attendo.core.engine.RoomAvailability
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.Semester
import com.attendo.data.AttendanceRepository
import com.attendo.data.SemesterRepository
import com.attendo.data.SettingsStore
import com.attendo.data.Timetable
import com.attendo.data.TimetableMigrator
import com.attendo.data.TimetableRepository
import com.attendo.ui.container
import com.attendo.ui.courses
import com.attendo.ui.hours
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import java.time.LocalDate

data class SeedUiState(
    val loaded: Boolean = false,
    val sections: List<String> = emptyList(),
    val section: String? = null,
    val batch: String? = null,
    val batchOptions: List<String> = emptyList(),
    val plan: SeedPlan? = null,
    /** Subject codes ticked for creation. */
    val selected: Set<String> = emptySet(),
    /** Codes already tracked, which cannot be ticked — seeding twice would double-count. */
    val alreadyTracked: Set<String> = emptySet(),
    /** Lines the bundled CSV could not read, worth admitting to rather than hiding. */
    val problems: Int = 0,
    /** How many courses were created, once the apply lands. The screen's cue to leave. */
    val created: Int? = null,
    /** Open-ended patterns already tracked by active courses, for cross-seed clash detection. */
    val existingBookings: List<Pair<String, RoomBooking>> = emptyList(),
    /** True while [SeedViewModel.apply] is persisting courses. */
    val applying: Boolean = false,
) {
    val proposals: List<SeedProposal> get() = plan?.proposals.orEmpty()

    val chosen: List<SeedProposal>
        get() = proposals.filter { it.course.code in selected && !isTracked(it) }

    val clashes: List<SeedClash>
        get() = SectionSeeder.clashesFor(chosen, existingBookings)

    val canApply: Boolean get() = chosen.isNotEmpty() && !applying && created == null

    val unitsChosen: Int get() = chosen.sumOf { it.unitsPerWeek }

    val selectionSummary: String
        get() = "${courses(chosen.size)} · ${hours(unitsChosen)}/week"

    fun isTracked(proposal: SeedProposal): Boolean =
        alreadyTracked.any { it.trim().equals(proposal.course.code.trim(), ignoreCase = true) }
}

/**
 * Turns a page of the printed timetable into courses.
 *
 * This is the difference between an app a student sets up in a minute and one they never
 * finish setting up — twenty slots typed by hand is where good intentions die. Nothing is
 * written until [apply], because the grid cannot know which elective group or lab batch
 * the student is actually in.
 */
class SeedViewModel(
    private val attendance: AttendanceRepository,
    private val timetables: TimetableRepository,
    private val settings: SettingsStore,
    private val semesters: SemesterRepository? = null,
    private val timetableMigration: TimetableMigrator? = null,
    private val clock: () -> LocalDate = LocalDate::now,
) : ViewModel() {

    private val choice = MutableStateFlow(Choice(settings.current.section, settings.current.batch))

    /** Tracks explicit user choices so switching batches within a section preserves manual exclusions. */
    private val selection = MutableStateFlow(SelectionOverrides())
    private val created = MutableStateFlow<Int?>(null)
    private val applying = MutableStateFlow(false)

    init {
        viewModelScope.launch { timetables.ensureLoaded() }
    }

    private val applyState = combine(created, applying) { count, busy -> count to busy }

    private val attendanceContext = combine(
        attendance.courses,
        attendance.patterns,
        semesters?.current ?: flowOf<Semester?>(null),
    ) { courses, patterns, currentSemester ->
        Triple(courses, patterns, currentSemester)
    }

    val state: StateFlow<SeedUiState> = combine(
        timetables.timetable,
        choice,
        selection,
        applyState,
        attendanceContext,
    ) { loadedTimetable, current, ticked, (createdCount, isApplying), (courses, patterns, currentSemester) ->
        if (!loadedTimetable.isLoaded) {
            return@combine SeedUiState(created = createdCount, applying = isApplying)
        }

        val effectiveTimetable = timetables.effectiveForSemester(loadedTimetable, currentSemester)
        val sections = RoomAvailability.sections(effectiveTimetable.bookings)
        val activeCourses = courses.filter { course ->
            !course.archived &&
                (currentSemester == null || course.semesterId == null || course.isIn(currentSemester))
        }
        val tracked = activeCourses.mapTo(mutableSetOf()) { it.code.trim() }
        val activeCourseById = activeCourses.associateBy { it.id }
        val existingBookings = patterns
            .filter { it.isOpenEnded && it.courseId in activeCourseById }
            .mapNotNull { pattern ->
                val course = activeCourseById[pattern.courseId] ?: return@mapNotNull null
                val rawBase = course.code.trim()
                    .replace(Regex("\\s+Lab$", RegexOption.IGNORE_CASE), "")
                    .replace(Regex("\\s+Tutorial$", RegexOption.IGNORE_CASE), "")
                val base = SectionSeeder.baseCode(
                    rawBase,
                    effectiveTimetable.subjects,
                    effectiveTimetable.stemExceptions,
                )
                base to RoomBooking(
                    dayOfWeek = pattern.dayOfWeek,
                    startHour = pattern.startHour,
                    units = pattern.units,
                    room = pattern.room,
                    subject = course.code.trim(),
                    section = current.section.orEmpty(),
                    faculty = null,
                    kind = pattern.kind,
                    batch = null,
                )
            }

        val calendar = settings.current.calendar
        val plan = current.section?.let { section ->
            SectionSeeder.plan(
                bookings = effectiveTimetable.bookings,
                section = section,
                termStart = calendar.termStart,
                batch = current.batch,
                subjects = effectiveTimetable.subjects,
                defaultTarget = settings.current.courseTarget,
                startFor = { code -> TimetableMigration.effectiveFromFor(code, calendar.termStart, effectiveTimetable.migrations) },
                stemExceptions = effectiveTimetable.stemExceptions,
                saturdayFrom = effectiveTimetable.saturdayStarts[section.trim()],
            )
        }

        SeedUiState(
            loaded = true,
            sections = sections,
            section = current.section,
            batch = current.batch,
            batchOptions = plan?.batchOptions.orEmpty(),
            plan = plan,
            selected = reconcileSelection(plan, tracked, ticked),
            alreadyTracked = tracked,
            problems = effectiveTimetable.problems.size,
            created = createdCount,
            existingBookings = existingBookings,
            applying = isApplying,
        )
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), SeedUiState())

    fun setSection(section: String) {
        // A batch label only means something within a section, so changing section drops it
        // and resets manual selections to the new section's defaults.
        choice.value = Choice(section, null)
        selection.value = SelectionOverrides()
    }

    fun setBatch(batch: String?) {
        choice.value = choice.value.copy(batch = batch)
    }

    fun toggle(code: String) {
        val currentlySelected = code in state.value.selected
        val current = selection.value
        selection.value = if (currentlySelected) {
            current.copy(
                included = current.included - code,
                excluded = current.excluded + code,
            )
        } else {
            current.copy(
                included = current.included + code,
                excluded = current.excluded - code,
            )
        }
    }

    fun selectAll() {
        selection.value = SelectionOverrides(defaultSelected = true)
    }

    fun selectNone() {
        selection.value = SelectionOverrides(defaultSelected = false)
    }

    /**
     * Creates the ticked courses, remembers the section, then generates the sessions the
     * term has produced so far — so the app opens with a backlog to mark rather than with
     * a correct-but-empty timetable.
     */
    fun apply() {
        if (created.value != null) return
        val chosen = state.value.chosen
        if (chosen.isEmpty()) return
        if (!applying.compareAndSet(false, true)) return
        val current = choice.value

        viewModelScope.launch {
            try {
                val activeSemester = semesters?.currentSemester()
                val count = attendance.applySeed(chosen, semesterId = activeSemester?.id)
                settings.setSection(current.section, current.batch)
                val loaded = timetables.ensureLoaded()
                val effective = timetables.effectiveForSemester(loaded, activeSemester)
                timetableMigration?.markApplied(effective.sequence)
                attendance.syncSessions(
                    settings.current.effectiveCalendar(effective),
                    clock(),
                )
                created.value = count
            } finally {
                applying.value = false
            }
        }
    }

    /** Reconciles explicit inclusions/exclusions against the current plan's eligible untracked courses. */
    private fun reconcileSelection(
        plan: SeedPlan?,
        tracked: Set<String>,
        overrides: SelectionOverrides,
    ): Set<String> =
        plan?.proposals
            ?.asSequence()
            ?.map { it.course.code }
            ?.filter { code -> tracked.none { it.trim().equals(code.trim(), ignoreCase = true) } }
            ?.filter { code ->
                if (overrides.defaultSelected) code !in overrides.excluded else code in overrides.included
            }
            ?.toSet()
            .orEmpty()

    private data class SelectionOverrides(
        val defaultSelected: Boolean = true,
        val included: Set<String> = emptySet(),
        val excluded: Set<String> = emptySet(),
    )

    private data class Choice(val section: String?, val batch: String?)

    companion object {
        private const val STOP_TIMEOUT_MS = 5_000L

        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                SeedViewModel(
                    attendance = container.attendance,
                    timetables = container.timetable,
                    settings = container.settings,
                    semesters = container.semesters,
                    timetableMigration = container.timetableMigration,
                )
            }
        }
    }
}
