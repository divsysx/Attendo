package com.attendo.data

import android.content.Context
import android.content.SharedPreferences
import com.attendo.core.data.Glossary
import com.attendo.core.data.ImportProblem
import com.attendo.core.data.TermHint
import com.attendo.core.data.TimetableBundle
import com.attendo.core.data.TimetableBundleCodec
import com.attendo.core.data.TimetableBundleResult
import com.attendo.core.data.TimetableCsv
import com.attendo.core.data.TimetableCutover
import com.attendo.core.data.TimetableMigration
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.Semester
import com.attendo.data.update.ConditionalTextResponse
import com.attendo.data.update.HttpClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.time.LocalDate

enum class TimetableSource {
    UNLOADED,
    BUNDLED,
    OTA_CACHE,
}

sealed interface TimetableRefreshResult {
    data class Updated(val sequence: Int, val revision: String) : TimetableRefreshResult
    data object UpToDate : TimetableRefreshResult
    data object Skipped : TimetableRefreshResult
    data object Failed : TimetableRefreshResult
}

/**
 * The room timetable, acronym keys, and edition metadata in force.
 *
 * [sequence] is `0` only on [EMPTY] (before initial load completes); every loaded timetable
 * (bundled or OTA) carries `sequence >= 1`.
 */
data class Timetable(
    val bookings: List<RoomBooking>,
    val subjects: Glossary,
    val faculty: Glossary,
    val problems: List<ImportProblem> = emptyList(),
    val revision: String = "",
    val sequence: Int = 0,
    val termHint: TermHint? = null,
    val stemExceptions: Set<String> = emptySet(),
    val migrations: List<TimetableCutover> = emptyList(),
    val source: TimetableSource = TimetableSource.UNLOADED,
    val saturdayTransitions: Map<String, LocalDate> = emptyMap(),
    val saturdayEffectiveFrom: Map<String, LocalDate> = emptyMap(),
) {
    val saturdayStarts by lazy {
        // The signed dates override locally inferred transitions for the same sections.
        TimetableMigration.saturdayStarts(bookings, migrations, subjects, stemExceptions,
            saturdayTransitions + saturdayEffectiveFrom)
    }
    val recurringSaturdaySections: Set<String> get() = saturdayStarts.keys

    /** An existing course can move to Saturday without appearing in 'introduced'. */
    internal fun after(previous: Timetable): Timetable {
        if (sequence <= previous.sequence || termHint?.year != previous.termHint?.year ||
            termHint?.type != previous.termHint?.type
        ) return this
        val change = migrations.firstOrNull { it.sequence > previous.sequence }?.effectiveFrom
        val transitions = mutableMapOf<String, LocalDate>()
        for (section in recurringSaturdaySections) {
            val start = if (section in previous.recurringSaturdaySections) {
                previous.saturdayStarts[section]
            } else change
            if (start != null && start != LocalDate.MIN) transitions[section] = start
        }
        return copy(saturdayTransitions = transitions)
    }

    val isLoaded: Boolean get() = sequence > 0

    val isEmpty: Boolean get() = bookings.isEmpty()

    /** The full subject name for a printed code, falling back to the code itself. */
    fun subjectName(code: String?): String = subjects.nameOf(code)

    /** "Prof. A.K. Tandon & Dr. Arjun Tyagi" for a `[AKT / AT]` cell. */
    fun facultyName(code: String?): String = faculty.label(code)

    companion object {
        val EMPTY = Timetable(emptyList(), Glossary.EMPTY, Glossary.EMPTY)
    }
}

/**
 * Offline-first 3-tier timetable store with reactive [StateFlow] reload:
 *
 * 1. Validated atomic `files/timetable/active.json` (accepted if ECDSA-verified and
 *    `sequence >= bundled.sequence`).
 * 2. Bundled CSV assets (`app/src/main/assets/{timetable,subjects,faculty}.csv`, `sequence = 1`).
 * 3. Background/manual HTTPS OTA fetch (`latest.json`) with `ETag` / `If-None-Match` and
 *    6-hour rate limiting. Fails closed on bad signature, invalid schema, HTTP error, or
 *    `sequence <= current.sequence`.
 */
class TimetableRepository(
    context: Context,
    private val httpClient: HttpClient = HttpClient(),
    private val bundleUrl: String = DEFAULT_BUNDLE_URL,
    private val publicKeySpki: String = TimetableBundleCodec.PINNED_PUBLIC_KEY_SPKI,
    private val fetchRemote: suspend (url: String, etag: String?) -> ConditionalTextResponse = { u, tag ->
        httpClient.getConditionalText(u, tag)
    },
    private val clockMs: () -> Long = System::currentTimeMillis,
    private val minRefreshIntervalMs: Long = DEFAULT_REFRESH_INTERVAL_MS,
    private val onTimetableUpdated: suspend () -> Unit = {},
) {

    private val appContext = context.applicationContext
    private val assets = appContext.assets
    private val timetableDir = File(appContext.filesDir, DIRECTORY_NAME)
    private val activeFile = File(timetableDir, ACTIVE_FILE_NAME)
    private val prefs: SharedPreferences =
        appContext.getSharedPreferences(TimetableMigrator.FILE_NAME, Context.MODE_PRIVATE)

    private val loadMutex = Mutex()
    private val refreshMutex = Mutex()
    private val bundledFallback: Timetable by lazy { loadBundledAssets() }

    private val _timetable = MutableStateFlow(Timetable.EMPTY)
    val timetable: StateFlow<Timetable> = _timetable.asStateFlow()

    /** Ensures the initial 3-tier local load has completed and returns the active [Timetable]. */
    suspend fun timetable(): Timetable = ensureLoaded()

    /**
     * Returns [loaded] when its `termHint` matches [semester] (or when either is null), and falls
     * back to the bundled baseline when a newer-semester OTA bundle is cached on disk while the
     * student deferred rollover ("Remind me later").
     */
    fun effectiveForSemester(loaded: Timetable, semester: Semester?): Timetable {
        if (!loaded.isLoaded) return loaded
        val bundleTerm = loaded.termHint?.toSemester()
        if (semester != null && bundleTerm != null && !semester.isSameTermAs(bundleTerm)) {
            val fallback = bundledFallback
            val fallbackTerm = fallback.termHint?.toSemester()
            if (fallbackTerm == null || semester.isSameTermAs(fallbackTerm)) {
                return fallback
            }
            return Timetable.EMPTY
        }
        return loaded
    }

    /** Recurring Saturday sections applicable to [semester] once loaded, or null before load. */
    fun recurringSaturdaysFor(semester: Semester?): Set<String>? {
        val loaded = _timetable.value
        if (!loaded.isLoaded) return null
        return effectiveForSemester(loaded, semester).recurringSaturdaySections
    }

    /** Quiesces refresh/load locks and wipes in-memory + cached bundle state during Clear All. */
    suspend fun resetForClearAll() {
        refreshMutex.withLock {
            loadMutex.withLock {
                withContext(Dispatchers.IO) {
                    runCatching { activeFile.delete() }
                }
                prefs.edit().remove(KEY_ETAG).remove(KEY_LAST_CHECKED_AT_MS)
                    .remove(KEY_SATURDAY_SEQUENCE).remove(KEY_SATURDAY_TRANSITIONS).commit()
                _timetable.value = Timetable.EMPTY
            }
        }
    }

    suspend fun ensureLoaded(): Timetable {
        val current = _timetable.value
        if (current.isLoaded) return current
        return loadMutex.withLock {
            val loaded = _timetable.value
            if (loaded.isLoaded) return@withLock loaded
            val resolved = loadFromDiskOrAssets()
            _timetable.value = resolved
            resolved
        }
    }

    /**
     * Checks the remote signed bundle URL if rate-limit allows (or immediately when [force] is
     * true), verifies ECDSA signature + schema + monotonic sequence, writes atomically to
     * `files/timetable/active.json`, and updates [timetable] reactively.
     */
    suspend fun refreshIfDue(force: Boolean = false): TimetableRefreshResult = refreshMutex.withLock {
        val current = ensureLoaded()
        val now = clockMs()
        val lastChecked = prefs.getLong(KEY_LAST_CHECKED_AT_MS, 0L)
        if (!force && lastChecked > 0L && (now - lastChecked) < minRefreshIntervalMs) {
            return@withLock TimetableRefreshResult.Skipped
        }

        val etag = if (current.source == TimetableSource.OTA_CACHE && activeFile.isFile) {
            prefs.getString(KEY_ETAG, null)?.ifBlank { null }
        } else {
            if (prefs.contains(KEY_ETAG)) {
                prefs.edit().remove(KEY_ETAG).apply()
            }
            null
        }
        when (val response = fetchRemote(bundleUrl, etag)) {
            ConditionalTextResponse.NotModified -> {
                if (!activeFile.isFile) {
                    prefs.edit().remove(KEY_ETAG).apply()
                    return@withLock TimetableRefreshResult.Failed
                }
                prefs.edit().putLong(KEY_LAST_CHECKED_AT_MS, now).apply()
                TimetableRefreshResult.UpToDate
            }

            ConditionalTextResponse.Failed -> TimetableRefreshResult.Failed

            is ConditionalTextResponse.Modified -> {
                val decoded = TimetableBundleCodec.decodeAndVerify(
                    rawJson = response.body,
                    publicKeySpkiBase64 = publicKeySpki,
                    minSequence = BUNDLED_SEQUENCE,
                )
                val bundle = when (decoded) {
                    is TimetableBundleResult.Valid -> decoded.bundle
                    is TimetableBundleResult.Invalid -> {
                        // Fail closed: keep working timetable and do not overwrite active.json.
                        return@withLock TimetableRefreshResult.Failed
                    }
                }

                prefs.edit().putLong(KEY_LAST_CHECKED_AT_MS, now).apply()

                if (bundle.sequence <= current.sequence) {
                    if (response.etag != null) {
                        prefs.edit().putString(KEY_ETAG, response.etag).apply()
                    }
                    return@withLock TimetableRefreshResult.UpToDate
                }

                val written = writeAtomically(response.body)
                if (!written) return@withLock TimetableRefreshResult.Failed

                val updated = bundle.toTimetable(TimetableSource.OTA_CACHE).after(current)
                prefs.edit().apply {
                    if (response.etag != null) putString(KEY_ETAG, response.etag)
                    else remove(KEY_ETAG)
                    putInt(KEY_SATURDAY_SEQUENCE, updated.sequence)
                    putStringSet(KEY_SATURDAY_TRANSITIONS, updated.saturdayTransitions.mapTo(mutableSetOf()) {
                        (section, date) -> "$date|$section"
                    })
                }.apply()

                _timetable.value = updated
                runCatching { onTimetableUpdated() }
                TimetableRefreshResult.Updated(bundle.sequence, bundle.revision)
            }
        }
    }

    private suspend fun loadFromDiskOrAssets(): Timetable = withContext(Dispatchers.IO) {
        val bundled = bundledFallback
        if (activeFile.isFile) {
            val cached = runCatching { activeFile.readText(Charsets.UTF_8) }.getOrNull()
            if (cached != null) {
                val decoded = TimetableBundleCodec.decodeAndVerify(
                    rawJson = cached,
                    publicKeySpkiBase64 = publicKeySpki,
                    minSequence = bundled.sequence,
                )
                if (decoded is TimetableBundleResult.Valid && decoded.bundle.sequence >= bundled.sequence) {
                    val edition = decoded.bundle.toTimetable(TimetableSource.OTA_CACHE)
                    if (prefs.getInt(KEY_SATURDAY_SEQUENCE, 0) != edition.sequence) {
                        return@withContext edition.after(bundled)
                    }
                    val transitions = prefs.getStringSet(KEY_SATURDAY_TRANSITIONS, null).orEmpty()
                        .mapNotNull { entry ->
                            val date = runCatching { LocalDate.parse(entry.substringBefore('|')) }.getOrNull()
                            date?.let { entry.substringAfter('|') to it }
                        }.toMap()
                    return@withContext edition.copy(saturdayTransitions = transitions)
                }
            }
            // Corrupt or unverifiable active.json: delete it and clear any stale ETag so the next
            // OTA check does not get locked out by HTTP 304 Not Modified.
            runCatching { activeFile.delete() }
            prefs.edit().remove(KEY_ETAG).apply()
        } else if (prefs.contains(KEY_ETAG)) {
            prefs.edit().remove(KEY_ETAG).apply()
        }
        bundled
    }

    private fun loadBundledAssets(): Timetable {
        val text = readAsset(TIMETABLE_ASSET)
        val imported = TimetableCsv.parse(text)
        val defaultSemester = Semester.of(AcademicCalendar.DEFAULT_2026_27)
        return Timetable(
            bookings = TimetableCsv.mergeAdjacent(imported.bookings),
            subjects = Glossary.parse(readAsset(SUBJECTS_ASSET)),
            faculty = Glossary.parse(readAsset(FACULTY_ASSET)),
            problems = imported.problems,
            revision = BUNDLED_REVISION,
            sequence = BUNDLED_SEQUENCE,
            termHint = TermHint(
                year = defaultSemester.year,
                type = defaultSemester.type,
                startDate = defaultSemester.startDate,
                endDate = defaultSemester.endDate,
            ),
            stemExceptions = BUNDLED_STEM_EXCEPTIONS,
            migrations = listOf(TimetableMigration.DEFAULT_CUTOVER),
            source = TimetableSource.BUNDLED,
        )
    }

    private suspend fun writeAtomically(content: String): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            if (!timetableDir.exists()) timetableDir.mkdirs()
            val temp = File(timetableDir, "$ACTIVE_FILE_NAME.tmp")
            temp.writeText(content, Charsets.UTF_8)
            if (activeFile.exists() && !temp.renameTo(activeFile)) {
                activeFile.delete()
                check(temp.renameTo(activeFile)) { "atomic rename of timetable bundle failed" }
            } else if (!activeFile.exists()) {
                check(temp.renameTo(activeFile)) { "atomic rename of timetable bundle failed" }
            }
            true
        }.getOrDefault(false)
    }

    private fun TimetableBundle.toTimetable(source: TimetableSource): Timetable = Timetable(
        bookings = bookings,
        subjects = subjects,
        faculty = faculty,
        problems = emptyList(),
        revision = revision,
        sequence = sequence,
        termHint = termHint,
        stemExceptions = stemExceptions,
        migrations = migrations,
        saturdayEffectiveFrom = saturdayEffectiveFrom,
        source = source,
    )

    private fun readAsset(name: String): String =
        assets.open(name).bufferedReader().use { it.readText() }

    companion object {
        const val DEFAULT_BUNDLE_URL: String =
            "https://raw.githubusercontent.com/divsysx/Attendo/main/timetables/latest.json"

        const val DIRECTORY_NAME: String = "timetable"
        const val ACTIVE_FILE_NAME: String = "active.json"
        const val BUNDLED_SEQUENCE: Int = 1
        const val BUNDLED_REVISION: String = "2026-odd-r1"
        val BUNDLED_STEM_EXCEPTIONS: Set<String> = setOf("ECA-A", "ECA-B")

        private const val DEFAULT_REFRESH_INTERVAL_MS: Long = 6L * 60L * 60L * 1000L
        private const val TIMETABLE_ASSET = "timetable.csv"
        private const val SUBJECTS_ASSET = "subjects.csv"
        private const val FACULTY_ASSET = "faculty.csv"
        private const val KEY_ETAG = "bundle_etag"
        private const val KEY_SATURDAY_SEQUENCE = "saturday_sequence"
        private const val KEY_SATURDAY_TRANSITIONS = "saturday_transitions"
        private const val KEY_LAST_CHECKED_AT_MS = "bundle_last_checked_at_ms"
    }
}
