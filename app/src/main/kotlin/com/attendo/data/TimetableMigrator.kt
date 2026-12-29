package com.attendo.data

import android.content.Context
import android.content.SharedPreferences
import com.attendo.core.data.MigrationPlan
import com.attendo.core.data.SectionSeeder
import com.attendo.core.data.TimetableMigration
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.time.LocalDate

/**
 * One-time dismissible Dashboard banner payload emitted after a mid-semester OTA revision
 * moves or renames tracked slots. Persisted per [sequence] until dismissed.
 */
data class TimetableMigrationNotice(
    val sequence: Int,
    val effectiveFrom: LocalDate,
    val slotsMoved: Int,
    val renamedCount: Int = 0,
)

/**
 * Reconciles tracked courses against a newer mid-semester OTA timetable edition while keeping
 * `v1.2 → v1.3` upgrades and new-semester rollovers strictly safe.
 *
 * Rules:
 * 1. **Baseline upgrade (`applied_sequence == 0 && sequence == 1`)**: stamp `applied_sequence = 1`,
 *    touch zero DB rows, emit no banner.
 * 2. **New Semester OTA (`termHint` differs in `(year, type)` from current semester)**: touch zero
 *    rows and do not advance `applied_sequence`; `RolloverGate` handles explicit user rollover.
 * 3. **Mid-Semester Revision OTA (`sequence > applied_sequence` and same `(year, type)`)**:
 *    - Pull remote sync state first (`pullBeforeMigration`) when linked so devices don't race
 *      duplicate migrations.
 *    - Retire/open slots from `effectiveFrom`, preserving all `HELD` / `CANCELLED` history.
 *    - Emit a one-time dismissible [TimetableMigrationNotice] persisted per `sequence`.
 */
class TimetableMigrator(
    context: Context,
    private val attendance: AttendanceRepository,
    private val timetables: TimetableRepository,
    private val settings: SettingsStore,
    private val semesters: SemesterRepository? = null,
    private val rollover: RolloverRepository? = null,
    private val pullBeforeMigration: suspend () -> Unit = {},
    private val clock: () -> LocalDate = LocalDate::now,
) {

    private val prefs: SharedPreferences =
        context.getSharedPreferences(FILE_NAME, Context.MODE_PRIVATE)

    private val runMutex = Mutex()

    private val _migrationNotice = MutableStateFlow(readPendingNotice())
    val migrationNotice: StateFlow<TimetableMigrationNotice?> = _migrationNotice.asStateFlow()

    /** The bundle sequence recorded as applied, or 0 on a fresh / pre-OTA install. */
    val appliedSequence: Int get() = prefs.getInt(KEY_SEQUENCE, 0)

    /** Legacy revision digest kept for diagnostics. */
    val appliedRevision: String? get() = prefs.getString(KEY_REVISION, null)

    /**
     * Marks [sequence] as already reconciled (called after fresh seeding or explicit semester
     * rollover) so a subsequent [run] does not migrate against the edition just adopted.
     */
    fun markApplied(sequence: Int) {
        if (sequence <= 0) return
        val next = maxOf(appliedSequence, sequence)
        prefs.edit().putInt(KEY_SEQUENCE, next).apply()
    }

    /** Dismisses the Dashboard migration banner for [sequence] permanently. */
    fun dismissNotice(sequence: Int) {
        val dismissed = maxOf(prefs.getInt(KEY_DISMISSED_NOTICE_SEQUENCE, 0), sequence)
        prefs.edit()
            .putInt(KEY_DISMISSED_NOTICE_SEQUENCE, dismissed)
            .remove(KEY_NOTICE_SEQUENCE)
            .remove(KEY_NOTICE_EFFECTIVE_FROM)
            .remove(KEY_NOTICE_SLOTS_MOVED)
            .remove(KEY_NOTICE_RENAMED_COUNT)
            .apply()
        _migrationNotice.value = null
    }

    /**
     * Evaluates and applies a mid-semester OTA migration if due.
     *
     * @return the applied [MigrationPlan], or null when nothing was migrated (already applied,
     *   baseline v1.2→v1.3 upgrade, new semester awaiting rollover, or no section set).
     */
    suspend fun run(): MigrationPlan? = runMutex.withLock {
        val timetable = timetables.timetable()
        if (!timetable.isLoaded) return@withLock null

        val lastApplied = appliedSequence

        // v1.2 -> v1.3 baseline upgrade: never touch existing records or show a banner.
        if (lastApplied == 0 && timetable.sequence == TimetableRepository.BUNDLED_SEQUENCE) {
            prefs.edit()
                .putInt(KEY_SEQUENCE, timetable.sequence)
                .putString(KEY_REVISION, timetable.revision)
                .apply()
            return@withLock null
        }

        if (timetable.sequence <= lastApplied) return@withLock null

        // New-semester OTA guard: never auto-wipe or run mid-semester slot migration against
        // courses from a previous (year, type) term. RolloverGate owns the transition when
        // tracked data exists.
        val currentSemester = semesters?.currentSemester()
        val bundleTerm = timetable.termHint?.toSemester()
        val existingCourses = attendance.courses.first()
        val existingSessions = attendance.sessions.first()
        val hasTrackedData = existingCourses.isNotEmpty() || existingSessions.isNotEmpty()
        if (hasTrackedData && currentSemester != null && bundleTerm != null && !currentSemester.isSameTermAs(bundleTerm)) {
            return@withLock null
        }

        // Fresh install with zero tracked data: adopt the active bundle's termHint verbatim
        // into both Room and SettingsStore and stamp the sequence silently with no banner.
        if (!hasTrackedData) {
            if (bundleTerm != null) {
                runCatching { rollover?.establishSilently(bundleTerm) }
            }
            prefs.edit()
                .putInt(KEY_SEQUENCE, timetable.sequence)
                .putString(KEY_REVISION, timetable.revision)
                .apply()
            return@withLock null
        }

        val currentSettings = settings.current
        val section = currentSettings.section?.trim()?.takeIf { it.isNotEmpty() }

        // Pull latest cloud state first when signed into a linked GitHub account so multiple
        // devices do not race duplicate pattern migrations.
        runCatching { pullBeforeMigration() }
        // The pull itself can roll over the semester. Don't apply the old
        // bundle to a newly active course that happens to share its code.
        if (semesters?.currentSemester()?.id != currentSemester?.id) return@withLock null

        val applicableCutovers = timetable.migrations
            .filter { it.sequence > lastApplied && it.sequence <= timetable.sequence }
            .sortedBy { it.sequence }
        val effectiveFrom = applicableCutovers.firstOrNull()?.effectiveFrom ?: clock()
        val renames = TimetableMigration.composeRenames(applicableCutovers)

        val plan = if (section != null) {
            TimetableMigration.plan(
                courses = attendance.activeCourses.first(),
                patterns = attendance.activePatterns.first(),
                incoming = SectionSeeder.plan(
                    bookings = timetable.bookings,
                    section = section,
                    termStart = effectiveFrom,
                    batch = currentSettings.batch,
                    subjects = timetable.subjects,
                    defaultTarget = currentSettings.courseTarget,
                    startFor = { code ->
                        TimetableMigration.effectiveFromFor(code, effectiveFrom, applicableCutovers)
                    },
                    stemExceptions = timetable.stemExceptions,
                    saturdayFrom = timetable.saturdayStarts[section],
                ).proposals,
                effectiveFrom = effectiveFrom,
                renames = renames,
            )
        } else {
            MigrationPlan(effectiveFrom = effectiveFrom)
        }

        if (!plan.isEmpty) attendance.applyTimetableMigration(plan)
        // The timetable may enable an already tracked Saturday pattern without
        // changing its slot identity. Catch it up even with an empty migration plan.
        if (!plan.isEmpty || section in timetable.recurringSaturdaySections) {
            val effectiveCalendar = settings.current.effectiveCalendar(timetable)
            attendance.syncSessions(effectiveCalendar, clock())
        }

        prefs.edit()
            .putInt(KEY_SEQUENCE, timetable.sequence)
            .putString(KEY_REVISION, timetable.revision)
            .apply()

        val slotsMoved = maxOf(plan.addedCount, plan.retiredCount)
        if (timetable.sequence > prefs.getInt(KEY_DISMISSED_NOTICE_SEQUENCE, 0)) {
            val notice = TimetableMigrationNotice(
                sequence = timetable.sequence,
                effectiveFrom = plan.effectiveFrom,
                slotsMoved = slotsMoved,
                renamedCount = plan.renamedCount,
            )
            persistPendingNotice(notice)
            _migrationNotice.value = notice
        }

        plan
    }

    /** Resets applied markers for testing. */
    fun forget() {
        prefs.edit()
            .remove(KEY_SEQUENCE)
            .remove(KEY_REVISION)
            .remove(KEY_DISMISSED_NOTICE_SEQUENCE)
            .remove(KEY_NOTICE_SEQUENCE)
            .remove(KEY_NOTICE_EFFECTIVE_FROM)
            .remove(KEY_NOTICE_SLOTS_MOVED)
            .remove(KEY_NOTICE_RENAMED_COUNT)
            .apply()
        _migrationNotice.value = null
    }

    private fun persistPendingNotice(notice: TimetableMigrationNotice) {
        prefs.edit()
            .putInt(KEY_NOTICE_SEQUENCE, notice.sequence)
            .putString(KEY_NOTICE_EFFECTIVE_FROM, notice.effectiveFrom.toString())
            .putInt(KEY_NOTICE_SLOTS_MOVED, notice.slotsMoved)
            .putInt(KEY_NOTICE_RENAMED_COUNT, notice.renamedCount)
            .apply()
    }

    private fun readPendingNotice(): TimetableMigrationNotice? {
        val seq = prefs.getInt(KEY_NOTICE_SEQUENCE, 0)
        if (seq <= 0) return null
        if (seq <= prefs.getInt(KEY_DISMISSED_NOTICE_SEQUENCE, 0)) return null
        val effectiveFrom = prefs.getString(KEY_NOTICE_EFFECTIVE_FROM, null)
            ?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
            ?: return null
        val slotsMoved = prefs.getInt(KEY_NOTICE_SLOTS_MOVED, 0)
        val renamedCount = prefs.getInt(KEY_NOTICE_RENAMED_COUNT, 0)
        return TimetableMigrationNotice(
            sequence = seq,
            effectiveFrom = effectiveFrom,
            slotsMoved = slotsMoved,
            renamedCount = renamedCount,
        )
    }

    companion object {
        /** Its own file: this is not a setting, and must not be cleared or synced as one. */
        const val FILE_NAME: String = "attendo-timetable"

        private const val KEY_REVISION = "applied_revision"
        private const val KEY_SEQUENCE = "applied_sequence"
        private const val KEY_DISMISSED_NOTICE_SEQUENCE = "dismissed_notice_sequence"
        private const val KEY_NOTICE_SEQUENCE = "pending_notice_sequence"
        private const val KEY_NOTICE_EFFECTIVE_FROM = "pending_notice_effective_from"
        private const val KEY_NOTICE_SLOTS_MOVED = "pending_notice_slots_moved"
        private const val KEY_NOTICE_RENAMED_COUNT = "pending_notice_renamed_count"
    }
}
