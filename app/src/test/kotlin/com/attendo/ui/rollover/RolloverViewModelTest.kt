package com.attendo.ui.rollover

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.json.CanonicalJson
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern
import com.attendo.data.AppearanceStore
import com.attendo.data.AttendanceRepository
import com.attendo.data.BackupRepository
import com.attendo.data.DocumentStore
import com.attendo.data.RolloverRepository
import com.attendo.data.SafetySnapshotStore
import com.attendo.data.SemesterRepository
import com.attendo.data.SettingsStore
import com.attendo.data.ThemePreference
import com.attendo.data.TimetableMigrator
import com.attendo.data.TimetableRepository
import com.attendo.data.AppVersion
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.toEntity
import com.attendo.data.update.ConditionalTextResponse
import com.attendo.ui.settings.SettingsViewModel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.time.DayOfWeek
import java.time.LocalDate
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class RolloverViewModelTest {

    private lateinit var context: Context
    private lateinit var database: AttendoDatabase
    private lateinit var attendance: AttendanceRepository
    private lateinit var semesters: SemesterRepository
    private lateinit var settings: SettingsStore
    private lateinit var rollover: RolloverRepository
    private lateinit var backup: BackupRepository
    private lateinit var documents: DocumentStore
    private lateinit var keyPair: KeyPair
    private lateinit var publicKeySpki: String

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        File(context.filesDir, TimetableRepository.DIRECTORY_NAME).deleteRecursively()
        context.getSharedPreferences(TimetableMigrator.FILE_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        context.getSharedPreferences(SettingsStore.FILE_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        context.getSharedPreferences(AppearanceStore.FILE_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()

        database = Room.inMemoryDatabaseBuilder(context, AttendoDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        attendance = AttendanceRepository(database)
        semesters = SemesterRepository(database)
        settings = SettingsStore(context)
        rollover = RolloverRepository(database, settings, attendance)
        backup = BackupRepository(
            database = database,
            settings = settings,
            appVersion = AppVersion("1.3", 4L),
            safety = SafetySnapshotStore(File(context.filesDir, "backup-test")),
        )
        documents = DocumentStore(context.contentResolver)

        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"))
        keyPair = gen.generateKeyPair()
        publicKeySpki = Base64.getEncoder().encodeToString(keyPair.public.encoded)
    }

    @After
    fun tearDown() {
        database.close()
    }

    private fun signedBundle(
        sequence: Int,
        revision: String,
        termYear: Int,
        termType: String,
        termStart: String,
        termEnd: String,
        effectiveFrom: String,
    ): String {
        val payload = """
            {
              "sequence": $sequence,
              "revision": "$revision",
              "publishedAt": "2027-02-01T00:00:00Z",
              "termHint": {
                "year": $termYear,
                "type": "$termType",
                "startDate": "$termStart",
                "endDate": "$termEnd"
              },
              "stemExceptions": ["ECA-A", "ECA-B"],
              "recurringSaturdaySections": ["1st Yr CSE-A"],
              "migrations": [
                {
                  "sequence": $sequence,
                  "effectiveFrom": "$effectiveFrom",
                  "renames": {},
                  "introduced": []
                }
              ],
              "subjects": { "OS": "Operating Systems" },
              "faculty": { "AKS": "Dr. A.K. Sharma" },
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 2,
                  "room": "301",
                  "subject": "OS",
                  "section": "2nd Yr CSE-A",
                  "faculty": "AKS",
                  "kind": "L",
                  "batch": null
                }
              ]
            }
        """.trimIndent()
        val canonical = CanonicalJson.stringify(Json.parseToJsonElement(payload))
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(keyPair.private)
        sig.update(canonical.toByteArray(Charsets.UTF_8))
        val sigB64 = Base64.getEncoder().encodeToString(sig.sign())
        return """
            {
              "format": "attendo-timetable",
              "schemaVersion": 1,
              "signature": {
                "algorithm": "ecdsa-p256-sha256",
                "value": "$sigB64"
              },
              "payload": $payload
            }
        """.trimIndent()
    }

    private fun writeActiveBundle(rawJson: String) {
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(rawJson)
    }

    private fun drainUntil(timeoutMs: Long = 3_000L, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            if (predicate()) return
            Thread.sleep(15)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private suspend fun seedTrackedOddSemester() {
        val semId = database.semesterDao().insert(
            Semester(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
            ).toEntity(),
        )
        val courseId = database.courseDao().insert(
            Course(
                name = "Computer Networks",
                code = "CN",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = semId,
            ).toEntity(),
        )
        database.patternDao().insert(
            SessionPattern(
                courseId = courseId,
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 2,
                kind = SessionKind.LECTURE,
                room = "204",
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ).toEntity(),
        )
    }

    @Test
    fun `fresh AppearanceStore defaults to DARK and dynamicColors false`() {
        val store = AppearanceStore(context)
        assertEquals(ThemePreference.DARK, store.appearance.value.theme)
        assertFalse(store.appearance.value.dynamicColors)
    }

    @Test
    fun `fresh install with zero courses and sessions receiving seq 2 skips RolloverGate and adopts termHint verbatim`() = runBlocking {
        val seq2 = signedBundle(
            sequence = 2,
            revision = "2027-even-r1",
            termYear = 2027,
            termType = "EVEN",
            termStart = "2027-01-12",
            termEnd = "2027-05-08",
            effectiveFrom = "2027-01-12",
        )
        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.Modified(seq2, "\"etag-2\"") },
        )
        val migrator = TimetableMigrator(context, attendance, repo, settings, semesters)
        val vm = RolloverViewModel(
            semesters = semesters,
            rollover = rollover,
            backup = backup,
            documents = documents,
            timetables = repo,
            timetableMigration = migrator,
            attendance = attendance,
        )

        // First bundled seq 1 loads and establishes empty 2026 ODD.
        drainUntil { runBlocking { semesters.currentSemester() != null } }
        assertEquals(RolloverUiState.Idle, vm.state.value)

        // Now OTA seq 2 (2027 EVEN) arrives on a fresh user with 0 courses and 0 sessions.
        repo.refreshIfDue(force = true)
        drainUntil {
            runBlocking { semesters.currentSemester()?.type == SemesterType.EVEN } &&
                migrator.appliedSequence == 2
        }

        assertEquals(RolloverUiState.Idle, vm.state.value)
        assertNull(vm.pendingRollover.value)
        val active = semesters.currentSemester()
        assertNotNull(active)
        assertEquals(2027, active?.year)
        assertEquals(SemesterType.EVEN, active?.type)
        assertEquals(LocalDate.of(2027, 1, 12), active?.startDate)
        assertEquals(LocalDate.of(2027, 5, 8), active?.endDate)
        assertEquals(LocalDate.of(2027, 1, 12), settings.current.calendar.termStart)
        assertEquals(LocalDate.of(2027, 5, 8), settings.current.calendar.termEnd)
        assertEquals(2, migrator.appliedSequence)
    }

    @Test
    fun `fresh install loading mid-sem seq 3 directly skips RolloverGate and adopts termHint dates verbatim`() = runBlocking {
        // effectiveFrom (2027-02-15) intentionally differs from termHint.startDate (2027-01-12).
        val seq3 = signedBundle(
            sequence = 3,
            revision = "2027-even-r2",
            termYear = 2027,
            termType = "EVEN",
            termStart = "2027-01-12",
            termEnd = "2027-05-08",
            effectiveFrom = "2027-02-15",
        )
        writeActiveBundle(seq3)

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val migrator = TimetableMigrator(context, attendance, repo, settings, semesters)
        val vm = RolloverViewModel(
            semesters = semesters,
            rollover = rollover,
            backup = backup,
            documents = documents,
            timetables = repo,
            timetableMigration = migrator,
            attendance = attendance,
        )

        drainUntil {
            runBlocking { semesters.currentSemester()?.type == SemesterType.EVEN } &&
                migrator.appliedSequence == 3
        }

        assertEquals(RolloverUiState.Idle, vm.state.value)
        assertNull(vm.pendingRollover.value)
        val active = semesters.currentSemester()
        assertNotNull(active)
        assertEquals(LocalDate.of(2027, 1, 12), active?.startDate)
        assertEquals(LocalDate.of(2027, 5, 8), active?.endDate)
        assertEquals(LocalDate.of(2027, 1, 12), settings.current.calendar.termStart)
        assertEquals(LocalDate.of(2027, 5, 8), settings.current.calendar.termEnd)
        assertEquals(3, migrator.appliedSequence)
    }

    @Test
    fun `existing user tapping Remind me later retains pendingRollover and can reopen RolloverGate`() = runBlocking {
        seedTrackedOddSemester()
        val seq2 = signedBundle(
            sequence = 2,
            revision = "2027-even-r1",
            termYear = 2027,
            termType = "EVEN",
            termStart = "2027-01-12",
            termEnd = "2027-05-08",
            effectiveFrom = "2027-01-12",
        )
        writeActiveBundle(seq2)

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val migrator = TimetableMigrator(context, attendance, repo, settings, semesters)
        val vm = RolloverViewModel(
            semesters = semesters,
            rollover = rollover,
            backup = backup,
            documents = documents,
            timetables = repo,
            timetableMigration = migrator,
            attendance = attendance,
        )

        drainUntil { vm.state.value is RolloverUiState.Required }
        assertTrue(vm.state.value is RolloverUiState.Required)
        assertNotNull(vm.pendingRollover.value)

        // Tap Remind me later -> gate hides, but Settings still knows a rollover is pending.
        vm.remindLater()
        assertEquals(RolloverUiState.Idle, vm.state.value)
        assertNotNull(vm.pendingRollover.value)

        val settingsVm = SettingsViewModel(
            attendance = attendance,
            settings = settings,
            timetables = repo,
            version = AppVersion("1.3", 4L),
            updates = null,
            appearanceStore = AppearanceStore(context),
            semesters = semesters,
        )
        val settingsState = settingsVm.state.first { it.loaded && it.pendingRollover != null }
        assertEquals(LocalDate.of(2027, 1, 12), settingsState.pendingRollover?.bundled?.startDate)
        assertEquals(LocalDate.of(2027, 5, 8), settingsState.pendingRollover?.bundled?.endDate)

        // Reopen from Settings -> gate reappears immediately.
        vm.openPendingRollover()
        assertTrue(vm.state.value is RolloverUiState.Required)
    }

    @Test
    fun `RolloverGate and rollOver use mid-sem seq 3 bundle termHint dates verbatim`() = runBlocking {
        seedTrackedOddSemester()
        val seq3 = signedBundle(
            sequence = 3,
            revision = "2027-even-r2",
            termYear = 2027,
            termType = "EVEN",
            termStart = "2027-01-12",
            termEnd = "2027-05-08",
            effectiveFrom = "2027-02-20",
        )
        writeActiveBundle(seq3)

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val migrator = TimetableMigrator(context, attendance, repo, settings, semesters)
        val vm = RolloverViewModel(
            semesters = semesters,
            rollover = rollover,
            backup = backup,
            documents = documents,
            timetables = repo,
            timetableMigration = migrator,
            attendance = attendance,
        )

        drainUntil { vm.state.value is RolloverUiState.Required }
        val required = vm.state.value as RolloverUiState.Required
        assertEquals(LocalDate.of(2027, 1, 12), required.bundled.startDate)
        assertEquals(LocalDate.of(2027, 5, 8), required.bundled.endDate)

        vm.rollOver()
        drainUntil { vm.state.value is RolloverUiState.Idle && migrator.appliedSequence == 3 }

        val active = semesters.currentSemester()
        assertNotNull(active)
        assertEquals(2027, active?.year)
        assertEquals(SemesterType.EVEN, active?.type)
        assertEquals(LocalDate.of(2027, 1, 12), active?.startDate)
        assertEquals(LocalDate.of(2027, 5, 8), active?.endDate)
        assertEquals(LocalDate.of(2027, 1, 12), settings.current.calendar.termStart)
        assertEquals(LocalDate.of(2027, 5, 8), settings.current.calendar.termEnd)
        assertNull(vm.pendingRollover.value)
        assertEquals(3, migrator.appliedSequence)
    }
}
