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
) {
    val proposals: List<SeedProposal> get() = plan?.proposals.orEmpty()

    val chosen: List<SeedProposal>
        get() = proposals.filter { it.course.code in selected && !isTracked(it) }

    val clashes: List<SeedClash>
        get() = SectionSeeder.clashesFor(chosen)

    val canApply: Boolean get() = chosen.isNotEmpty()

    val unitsChosen: Int get() = chosen.sumOf { it.unitsPerWeek }

    val selectionSummary: String
        get() = "${courses(chosen.size)} · ${hours(unitsChosen)}/week"

    fun isTracked(proposal: SeedProposal): Boolean = proposal.course.code in alreadyTracked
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

    val state: StateFlow<SeedUiState> = combine(
        timetables.timetable,
        choice,
        selection,
        created,
        attendance.courses,
    ) { loadedTimetable, current, ticked, createdCount, courses ->
        if (!loadedTimetable.isLoaded) return@combine SeedUiState(created = createdCount)

        val sections = RoomAvailability.sections(loadedTimetable.bookings)
        val tracked = courses.mapTo(mutableSetOf()) { it.code }
        val calendar = settings.current.calendar
        val plan = current.section?.let { section ->
            SectionSeeder.plan(
                bookings = loadedTimetable.bookings,
                section = section,
                termStart = calendar.termStart,
                batch = current.batch,
                subjects = loadedTimetable.subjects,
                defaultTarget = settings.current.courseTarget,
                startFor = { code -> TimetableMigration.effectiveFromFor(code, calendar.termStart, loadedTimetable.migrations) },
                stemExceptions = loadedTimetable.stemExceptions,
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
            problems = loadedTimetable.problems.size,
            created = createdCount,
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
        val chosen = state.value.chosen
        if (chosen.isEmpty()) return
        if (!applying.compareAndSet(false, true)) return
        val current = choice.value

        viewModelScope.launch {
            try {
                val activeSemesterId = semesters?.currentSemester()?.id
                val count = attendance.applySeed(chosen, semesterId = activeSemesterId)
                settings.setSection(current.section, current.batch)
                val loaded = timetables.timetable.value
                timetableMigration?.markApplied(loaded.sequence)
                attendance.syncSessions(
                    settings.current.effectiveCalendar(loaded.recurringSaturdaySections),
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
            ?.filterNot { it in tracked }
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
