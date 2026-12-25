package com.attendo.ui.rollover

import android.net.Uri
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.ClassSession
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.rollover.RolloverDecision
import com.attendo.core.rollover.SemesterRecordRenderer
import com.attendo.core.rollover.detectRollover
import com.attendo.data.AttendanceRepository
import com.attendo.data.BackupRepository
import com.attendo.data.DocumentStore
import com.attendo.data.RolloverRepository
import com.attendo.data.RolloverResult
import com.attendo.data.SemesterRecordPdf
import com.attendo.data.SemesterRepository
import com.attendo.data.Timetable
import com.attendo.data.TimetableMigrator
import com.attendo.data.TimetableRepository
import com.attendo.ui.container
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import java.time.LocalDate

/**
 * What the rollover screen is doing, if anything.
 *
 * A sealed type rather than a bag of flags because the states are genuinely exclusive: the screen
 * is either absent ([Idle]), showing the blocking choice ([Required]), busy with a non-dismissible
 * operation ([Rolling] or [Exporting]), or reporting an outcome ([Notice]). Compose's `when` over
 * this is the whole rendering decision, and the compiler checks it is exhaustive.
 *
 * [Required] carries the two semesters the screen names — the one on the device ([current]) and the
 * one this build carries ([bundled]) — plus whether the student has already exported something this
 * session, which is what softens the "start new semester" confirmation.
 */
sealed interface RolloverUiState {
    /** No rollover is needed, or "remind me later" was chosen: the overlay is not shown. */
    data object Idle : RolloverUiState

    /** The stored semester differs from the bundled one: the blocking screen must be answered. */
    data class Required(
        val current: Semester,
        val bundled: Semester,
        val exportedThisSession: Boolean,
    ) : RolloverUiState

    /** Clearing the old semester and starting the new one. Non-dismissible. */
    data object Rolling : RolloverUiState

    /** Writing a Semester Record PDF or a full backup. Non-dismissible. */
    data object Exporting : RolloverUiState

    /** An outcome — a successful export, or a failed one — to acknowledge before returning to the choice. */
    data class Notice(val message: String, val ok: Boolean) : RolloverUiState
}

/**
 * The one place the new-semester question is asked and answered.
 *
 * The app keeps exactly one active semester. This ViewModel is the boundary between *detecting*
 * that the device's semester and the build's bundled one disagree and *acting* on it — and it is
 * the only thing that ever asks a student to clear their data. Three operations, all delegating to
 * [RolloverRepository]: export the previous semester as a PDF (a pure read, never clears), export a
 * full JSON backup (the existing path, unchanged), and roll over (the destructive, transactional
 * clear-and-initialise).
 *
 * ### How the screen appears and disappears
 *
 * Detection is driven by the bundled calendar [AcademicCalendar.DEFAULT_2026_27] — a compile-time
 * constant that moves forward with each release — compared to the stored current semester by
 * [Semester.isSameTermAs] (identity, not dates). Collecting [semesters]' current flow runs
 * [detectRollover] on every emission, so the screen appears the moment an update lands on a device
 * still holding an older term, and disappears the moment a rollover commits and the flow re-emits
 * the bundled semester (→ [RolloverDecision.None] → [Idle]). There is no persisted "done" flag —
 * idempotent detection is what keeps a completed rollover from re-prompting.
 *
 * ### "Remind me later" is session-scoped by design
 *
 * [remindLater] is a plain field on this ViewModel, not a setting. The ViewModel lives for the
 * process, so the choice holds for the session; the process dies, the field resets, and the next
 * launch runs detection afresh — the gate reappears if the semester still differs. There is no way
 * to defer the rollover indefinitely, which is the point.
 */
class RolloverViewModel(
    private val semesters: SemesterRepository,
    private val rollover: RolloverRepository,
    private val backup: BackupRepository,
    private val documents: DocumentStore,
    private val timetables: TimetableRepository? = null,
    private val timetableMigration: TimetableMigrator? = null,
    private val attendance: AttendanceRepository? = null,
    private val clock: () -> LocalDate = LocalDate::now,
) : ViewModel() {

    private val defaultBundled: Semester = Semester.of(AcademicCalendar.DEFAULT_2026_27)

    /** Target semester from the latest loaded OTA bundle's `termHint`, or the build's default. */
    private var targetSemester: Semester = defaultBundled
    private var targetSequence: Int = TimetableRepository.BUNDLED_SEQUENCE

    private val _state = MutableStateFlow<RolloverUiState>(RolloverUiState.Idle)
    val state: StateFlow<RolloverUiState> = _state.asStateFlow()

    /**
     * Non-null whenever a new-semester rollover is still pending, even after [remindLater] hides
     * the blocking gate. Settings observes this (or computes the same decision) so the student can
     * re-open [RolloverGate] anytime until they actually roll over.
     */
    private val _pendingRollover = MutableStateFlow<RolloverDecision.RolloverRequired?>(null)
    val pendingRollover: StateFlow<RolloverDecision.RolloverRequired?> = _pendingRollover.asStateFlow()

    /** Session-scoped: cleared by process death, never written to disk. See the class doc. */
    private var remindLater = false

    /** True once a PDF, CSV, or full backup has been written this session — softens the confirmation. */
    private var exportedThisSession = false

    /** The most recent detection inputs, so [dismissNotice] can re-decide without re-reading. */
    private var lastCurrent: Semester? = null
    private var lastHasTrackedData: Boolean = true

    init {
        viewModelScope.launch {
            timetables?.ensureLoaded()
        }
        viewModelScope.launch {
            val timetableFlow = timetables?.timetable
                ?: MutableStateFlow(Timetable.EMPTY).asStateFlow()
            val trackedStateFlow = if (attendance != null) {
                combine(attendance.courses, attendance.sessions) { courses, sessions ->
                    TrackedState(
                        hasTrackedData = courses.isNotEmpty() || sessions.isNotEmpty(),
                        sessions = sessions,
                    )
                }
            } else {
                MutableStateFlow(TrackedState(hasTrackedData = true, sessions = emptyList())).asStateFlow()
            }
            combine(
                semesters.current,
                timetableFlow,
                trackedStateFlow,
            ) { current, loadedTimetable, tracked ->
                DetectionInput(
                    current = current,
                    timetable = loadedTimetable,
                    hasTrackedData = tracked.hasTrackedData,
                    sessions = tracked.sessions,
                )
            }.collect { input ->
                // Wait for the local/cached timetable bundle to finish loading before establishing
                // a semester, so a fresh install with an OTA bundle on disk (seq 2/3) adopts its
                // termHint directly instead of racing against AcademicCalendar.DEFAULT_2026_27.
                if (timetables != null && !input.timetable.isLoaded) return@collect
                val resolvedTarget = input.timetable.termHint?.toSemester() ?: defaultBundled
                val resolvedSeq = if (input.timetable.isLoaded) {
                    input.timetable.sequence
                } else {
                    TimetableRepository.BUNDLED_SEQUENCE
                }
                val effectiveCurrent = if (input.current == null && input.hasTrackedData && input.sessions.isNotEmpty()) {
                    val inferred = inferLegacySemester(input.sessions)
                    if (!inferred.isSameTermAs(resolvedTarget)) {
                        runCatching { rollover.establishSilently(inferred) }.getOrDefault(inferred)
                    } else {
                        null
                    }
                } else {
                    input.current
                }
                lastCurrent = effectiveCurrent
                lastHasTrackedData = input.hasTrackedData
                targetSemester = resolvedTarget
                targetSequence = resolvedSeq
                applyDecision(effectiveCurrent, resolvedTarget, resolvedSeq, input.hasTrackedData)
            }
        }
    }

    /** Maps a detection result onto [state], honouring the session-scoped remind-later flag. */
    private suspend fun applyDecision(
        current: Semester?,
        target: Semester = targetSemester,
        sequence: Int = targetSequence,
        hasTrackedData: Boolean = lastHasTrackedData,
    ) {
        if (_state.value is RolloverUiState.Rolling || _state.value is RolloverUiState.Exporting) {
            return
        }
        when (val decision = detectRollover(current, target, hasTrackedData)) {
            is RolloverDecision.EstablishSilently -> {
                // Nothing to lose (no semester yet, or fresh install with zero tracked data).
                // Adopt the active bundle's termHint verbatim without showing RolloverGate.
                _pendingRollover.value = null
                _state.value = RolloverUiState.Idle
                val adopted = runCatching { rollover.establishSilently(target) }.isSuccess
                if (adopted) {
                    timetableMigration?.markApplied(sequence)
                }
            }

            is RolloverDecision.None -> {
                _pendingRollover.value = null
                _state.value = RolloverUiState.Idle
                // If this install still has zero tracked data (e.g. immediately after Clear All +
                // live OTA seq 2), ensure SettingsStore term dates stay synced with the active
                // bundle's termHint verbatim even when the semester row already matches.
                if (!hasTrackedData) {
                    rollover.syncFreshTermDates(target)
                }
            }

            is RolloverDecision.RolloverRequired -> {
                _pendingRollover.value = decision
                _state.value = if (remindLater) {
                    RolloverUiState.Idle
                } else {
                    RolloverUiState.Required(
                        current = decision.current,
                        bundled = decision.bundled,
                        exportedThisSession = exportedThisSession,
                    )
                }
            }
        }
    }

    // ---- exports (pure reads; never clear) -----------------------------------

    /**
     * Writes a Semester Record PDF of the *current* (previous) semester to [uri].
     *
     * A pure read followed by a file write — [RolloverRepository.snapshotFor] builds the doc from
     * data still on the device, [SemesterRecordPdf.export] lays it out, and [DocumentStore.write]
     * is the only I/O. Nothing is cleared, so a failed or cancelled export leaves the semester
     * exactly as it was. On success [exportedThisSession] is set, which weakens the confirmation
     * on "start new semester".
     */
    fun exportPdf(uri: Uri) {
        val required = _state.value as? RolloverUiState.Required ?: return
        _state.value = RolloverUiState.Exporting
        viewModelScope.launch {
            val result = runCatching {
                val doc = rollover.snapshotFor(required.current)
                val bytes = SemesterRecordPdf.export(doc)
                documents.write(uri, bytes)
                documents.displayName(uri)
            }
            if (result.isSuccess) exportedThisSession = true
            _state.value = RolloverUiState.Notice(
                message = result.fold(
                    onSuccess = { name -> "Semester record saved to ${name ?: "the file you chose"}." },
                    onFailure = { failure ->
                        "Couldn't save the semester record. ${failure.readable()}"
                    },
                ),
                ok = result.isSuccess,
            )
        }
    }

    /**
     * Writes a full JSON backup to [uri] — the existing, unchanged backup path.
     *
     * Delegates to [BackupRepository.exportBackup] and writes the text through [DocumentStore]. As
     * with the PDF, nothing on the device is touched; only the file is written.
     */
    fun exportBackup(uri: Uri) {
        _state.value = RolloverUiState.Exporting
        viewModelScope.launch {
            val result = runCatching {
                val text = backup.exportBackup()
                documents.write(uri, text)
                documents.displayName(uri)
            }
            if (result.isSuccess) exportedThisSession = true
            _state.value = RolloverUiState.Notice(
                message = result.fold(
                    onSuccess = { name -> "Full backup saved to ${name ?: "the file you chose"}." },
                    onFailure = { failure ->
                        "Couldn't save the backup. ${failure.readable()}"
                    },
                ),
                ok = result.isSuccess,
            )
        }
    }

    /**
     * Writes an attendance CSV spreadsheet of the previous semester to [uri].
     *
     * Scoped to the finishing semester's active courses and configured [AttendanceWindow] so the
     * rows match the figures on screen and in the Semester Record PDF; leaves device data untouched.
     */
    fun exportCsv(uri: Uri) {
        val current = (_state.value as? RolloverUiState.Required)?.current ?: lastCurrent
        _state.value = RolloverUiState.Exporting
        viewModelScope.launch {
            val result = runCatching {
                val csv = backup.exportSemesterAttendanceCsv(current)
                documents.write(uri, csv)
                documents.displayName(uri)
            }
            if (result.isSuccess) exportedThisSession = true
            _state.value = RolloverUiState.Notice(
                message = result.fold(
                    onSuccess = { name -> "Attendance CSV saved to ${name ?: "the file you chose"}." },
                    onFailure = { failure ->
                        "Couldn't save the attendance CSV. ${failure.readable()}"
                    },
                ),
                ok = result.isSuccess,
            )
        }
    }

    // ---- the destructive rollover --------------------------------------------

    fun rollOver() {
        if (_state.value is RolloverUiState.Rolling) return
        _state.value = RolloverUiState.Rolling
        val target = targetSemester
        val seq = targetSequence
        viewModelScope.launch {
            when (val result = rollover.rolloverTo(target)) {
                is RolloverResult.Done -> {
                    val noticeSeq = timetableMigration?.migrationNotice?.value?.sequence ?: 0
                    timetableMigration?.dismissNotice(maxOf(seq, noticeSeq))
                    timetableMigration?.markApplied(seq)
                    _pendingRollover.value = null
                    _state.value = RolloverUiState.Idle
                }

                is RolloverResult.Failed -> _state.value = RolloverUiState.Notice(
                    message = result.message,
                    ok = false,
                )
            }
        }
    }

    /** Hides the gate for this session only. Reappears on next launch or via Settings if still pending. */
    fun remindLater() {
        remindLater = true
        _state.value = RolloverUiState.Idle
    }

    /** Re-opens [RolloverGate] from Settings when a new-semester rollover was deferred earlier. */
    fun openPendingRollover() {
        val pending = _pendingRollover.value ?: return
        remindLater = false
        _state.value = RolloverUiState.Required(
            current = pending.current,
            bundled = pending.bundled,
            exportedThisSession = exportedThisSession,
        )
    }

    /**
     * Acknowledges a [RolloverUiState.Notice] and returns to the choice.
     *
     * A notice never follows a successful rollover — that path goes straight to Idle — so the
     * semester on the device still differs from the bundled one, and re-running detection lands
     * back on [RolloverUiState.Required], carrying whatever was exported this session.
     */
    fun dismissNotice() {
        viewModelScope.launch {
            applyDecision(lastCurrent, targetSemester, targetSequence, lastHasTrackedData)
        }
    }

    // ---- file names ----------------------------------------------------------

    /** The name to suggest for a Semester Record PDF — the previous semester, not the new one. */
    fun suggestedPdfFileName(): String {
        val current = (_state.value as? RolloverUiState.Required)?.current ?: targetSemester
        return SemesterRecordRenderer.suggestedFileName(current, clock())
    }

    /** The name to suggest for an attendance CSV export. */
    fun suggestedCsvFileName(): String = backup.suggestedCsvFileName()

    /** The name to suggest for a full JSON backup — the existing backup naming convention. */
    fun suggestedBackupFileName(): String = backup.suggestedBackupFileName()

    private fun Throwable.readable(): String =
        message?.trim()?.ifBlank { null } ?: (this::class.simpleName ?: "")

    private fun inferLegacySemester(sessions: List<ClassSession>): Semester {
        val minDate = sessions.minOfOrNull { it.date } ?: return defaultBundled
        val maxDate = sessions.maxOfOrNull { it.date } ?: minDate
        val inferredType = SemesterType.startingOn(minDate)
        if (minDate.year == defaultBundled.year && inferredType == defaultBundled.type) {
            return Semester(
                year = defaultBundled.year,
                type = defaultBundled.type,
                startDate = minOf(minDate, defaultBundled.startDate),
                endDate = maxOf(maxDate, defaultBundled.endDate),
            )
        }
        val defaultSpanEnd = if (inferredType == SemesterType.ODD) {
            LocalDate.of(minDate.year, 12, 15)
        } else {
            LocalDate.of(minDate.year, 5, 15)
        }
        return Semester(
            year = minDate.year,
            type = inferredType,
            startDate = minDate,
            endDate = maxOf(maxDate, defaultSpanEnd),
        )
    }

    private data class TrackedState(
        val hasTrackedData: Boolean,
        val sessions: List<ClassSession>,
    )

    private data class DetectionInput(
        val current: Semester?,
        val timetable: Timetable,
        val hasTrackedData: Boolean,
        val sessions: List<ClassSession> = emptyList(),
    )

    companion object {
        val Factory: ViewModelProvider.Factory = viewModelFactory {
            initializer {
                val app = container
                RolloverViewModel(
                    semesters = app.semesters,
                    rollover = app.rollover,
                    backup = app.backup,
                    documents = app.documents,
                    timetables = app.timetable,
                    timetableMigration = app.timetableMigration,
                    attendance = app.attendance,
                )
            }
        }
    }
}
