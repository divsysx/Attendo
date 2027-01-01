package com.attendo.data

import android.app.Application
import android.content.ContentResolver
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.pdf.PdfDocument
import android.net.Uri
import android.os.Looper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.json.CanonicalJson
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.AttendanceBasis
import com.attendo.core.model.AttendanceStart
import com.attendo.core.model.ClassSession
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern
import com.attendo.core.model.SessionStatus
import com.attendo.core.model.UnitMask
import com.attendo.core.rollover.CourseRow
import com.attendo.core.rollover.SemesterRecordDoc
import com.attendo.core.rollover.SessionRow
import com.attendo.core.update.ApkVerification
import com.attendo.core.update.AppVersionRef
import com.attendo.core.update.GitHubReleaseParser
import com.attendo.core.update.ReleaseChannel
import com.attendo.core.update.UpdateManifest
import com.attendo.data.analytics.UsageAnalytics
import com.attendo.data.community.CommunityIdentityStore
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.toEntity
import com.attendo.data.update.ConditionalTextResponse
import com.attendo.data.update.GitHubApi
import com.attendo.data.update.HttpClient
import com.attendo.data.update.UpdateCheckStore
import com.attendo.data.update.UpdateFiles
import com.attendo.data.update.UpdateManager
import com.attendo.data.update.UpdateProvider
import com.attendo.data.update.UpdateState
import com.attendo.data.update.UpdateVerifier
import com.attendo.ui.attendance.CourseEditorViewModel
import com.attendo.ui.attendance.DashboardCsvExportState
import com.attendo.ui.attendance.DashboardViewModel
import com.attendo.ui.attendance.SeedViewModel
import com.attendo.ui.attendance.SlotDraft
import com.attendo.ui.rollover.RolloverUiState
import com.attendo.ui.rollover.RolloverViewModel
import com.attendo.ui.settings.BackupViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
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
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.ServerSocket
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.util.Base64
import kotlin.concurrent.thread

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class Stage3AppHardeningTest {

    private lateinit var context: Context
    private lateinit var database: AttendoDatabase
    private lateinit var attendance: AttendanceRepository
    private lateinit var semesters: SemesterRepository
    private lateinit var settings: SettingsStore
    private lateinit var keyPair: KeyPair
    private lateinit var publicKeySpki: String

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        File(context.filesDir, TimetableRepository.DIRECTORY_NAME).deleteRecursively()
        File(context.filesDir, "backup").deleteRecursively()
        File(context.filesDir, "updates").deleteRecursively()
        for (name in AppReset.clearedPreferenceFiles) {
            context.getSharedPreferences(name, Context.MODE_PRIVATE).edit().clear().commit()
        }

        database = Room.inMemoryDatabaseBuilder(context, AttendoDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        attendance = AttendanceRepository(database)
        semesters = SemesterRepository(database)
        settings = SettingsStore(context)

        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"))
        keyPair = gen.generateKeyPair()
        publicKeySpki = Base64.getEncoder().encodeToString(keyPair.public.encoded)
    }

    @After
    fun tearDown() {
        TestShadowPdfDocument.reset()
        if (database.isOpen) {
            database.close()
        }
    }

    private fun pumpUntil(timeoutMs: Long = 3_000L, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            if (predicate()) return
            Thread.sleep(15)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun signEnvelope(payload: String): String {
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

    @Test
    @Config(shadows = [TestShadowPdfDocument::class])
    fun `H1 SemesterRecordPdf offsets table columns by page margin and renders valid PDF`() {
        val doc = SemesterRecordDoc(
            title = "Attendo — Semester Record",
            displayName = "Divyansh",
            semesterLabel = "Odd semester 2026–27",
            academicYear = "2026–27",
            dateRange = "28 Jul – 20 Nov 2026",
            exportedOn = LocalDate.of(2026, 11, 21),
            overallPercent = null,
            overallUnitsAttended = 0,
            overallUnitsHeld = 0,
            target = Percent.DEFAULT_TARGET,
            section = "2nd Yr CSE-A",
            batch = "A1",
            courses = listOf(
                CourseRow(
                    code = "VERY-LONG-COURSE-CODE-EXCEEDING-FIFTY-POINTS-EVEN-IN-ROBOLECTRIC-STUB",
                    name = "Analog and Digital Electronic Circuits Laboratory",
                    percent = null,
                    unitsHeld = 0,
                    unitsAttended = 0,
                    target = Percent.DEFAULT_TARGET,
                    meetsTarget = true,
                    sessionsHeld = 0,
                    sessionsCancelled = 0,
                    sessionsAwaitingReview = 0,
                ),
            ),
            sessions = listOf(
                SessionRow(
                    date = LocalDate.of(2026, 8, 3),
                    courseCode = "ADEC",
                    startHour = 9,
                    unitsPlanned = 2,
                    unitsAttended = 0,
                    statusLabel = "Cancelled",
                ),
            ),
        )

        TestShadowPdfDocument.reset()
        val pdfBytes = SemesterRecordPdf.export(doc)
        assertTrue("Rendered PDF bytes must start with %PDF", String(pdfBytes, 0, 4, Charsets.US_ASCII) == "%PDF")

        val writerClass = Class.forName("com.attendo.data.PdfPageWriter")
        val colCode = writerClass.getDeclaredField("COL_CODE").apply { isAccessible = true }.getFloat(null)
        val colTgtR = writerClass.getDeclaredField("COL_TGT_R").apply { isAccessible = true }.getFloat(null)
        val sDate = writerClass.getDeclaredField("S_DATE").apply { isAccessible = true }.getFloat(null)

        assertTrue("Course table COL_CODE ($colCode) must respect 40pt left margin", colCode >= 40f)
        assertTrue("Course table COL_TGT_R ($colTgtR) must fit within 555pt right margin", colTgtR <= 555f)
        assertTrue("Session table S_DATE ($sDate) must respect 40pt left margin", sDate >= 40f)

        val drawnTexts = TestShadowPdfDocument.canvases.flatMap { canvas ->
            val sc = shadowOf(canvas)
            (0 until sc.textHistoryCount).map { idx -> sc.getDrawnTextEvent(idx) }
        }
        assertFalse(
            "Overlong course code must be ellipsized so it does not collide with Course column",
            drawnTexts.any { it.text == "VERY-LONG-COURSE-CODE-EXCEEDING-FIFTY-POINTS-EVEN-IN-ROBOLECTRIC-STUB" },
        )
    }

    @Test
    fun `H5 TimetableRepository clears stale ETag when active json is missing or corrupt`() = runBlocking {
        val validBundle = signEnvelope(
            """
            {
              "sequence": 3,
              "revision": "2026-odd-r2",
              "publishedAt": "2026-10-01T00:00:00Z",
              "termHint": {
                "year": 2026,
                "type": "ODD",
                "startDate": "2026-07-28",
                "endDate": "2026-11-20"
              },
              "stemExceptions": ["ECA-A", "ECA-B"],
              "recurringSaturdaySections": ["1st Yr CSE-A"],
              "migrations": [],
              "subjects": { "ADEC": "Analog and Digital Electronic Circuits" },
              "faculty": {},
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 2,
                  "room": "318",
                  "subject": "ADEC",
                  "section": "2nd Yr CSE-A",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                }
              ]
            }
            """.trimIndent(),
        )

        // Simulate stale ETag left behind after active.json was deleted or corrupted.
        val prefs = context.getSharedPreferences(TimetableMigrator.FILE_NAME, Context.MODE_PRIVATE)
        prefs.edit().putString("bundle_etag", "\"etag-2\"").commit()
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        val activeFile = File(dir, TimetableRepository.ACTIVE_FILE_NAME)
        activeFile.writeText("{corrupt json")

        val receivedEtags = mutableListOf<String?>()
        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, etag ->
                receivedEtags += etag
                if (etag == "\"etag-2\"") {
                    ConditionalTextResponse.NotModified
                } else {
                    ConditionalTextResponse.Modified(validBundle, "\"etag-2\"")
                }
            },
        )

        assertEquals(2, repo.timetable().sequence)
        assertFalse("Corrupt active.json should be cleaned up", activeFile.exists())

        val refresh = repo.refreshIfDue(force = true)
        assertTrue("Expected Updated instead of 304 lock-out, got $refresh", refresh is TimetableRefreshResult.Updated)
        assertEquals(listOf<String?>(null), receivedEtags)
        assertEquals(3, repo.timetable.value.sequence)
        assertTrue(activeFile.isFile)
    }

    @Test
    fun `H6 deferred new-semester OTA does not leak courses into active Odd semester while same-semester OTA recurring Saturdays apply`() = runBlocking {
        // 1. Seed active 2026 ODD semester in Room.
        val oddId = database.semesterDao().insert(
            Semester(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
            ).toEntity(),
        )
        settings.setTermDates(LocalDate.of(2026, 7, 28), LocalDate.of(2026, 11, 20))
        settings.setSection("2nd Yr CSE-A", null)
        val courseId = database.courseDao().insert(
            Course(
                name = "ADEC",
                code = "ADEC",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = oddId,
            ).toEntity(),
        )
        database.patternDao().insert(
            SessionPattern(
                courseId = courseId,
                dayOfWeek = DayOfWeek.SATURDAY,
                startHour = 10,
                units = 2,
                kind = SessionKind.LECTURE,
                room = "204",
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ).toEntity(),
        )

        // Write a deferred 2027 EVEN OTA bundle (student tapped "Remind me later").
        val evenBundle = signEnvelope(
            """
            {
              "sequence": 2,
              "revision": "2027-even-r1",
              "publishedAt": "2027-01-02T00:00:00Z",
              "termHint": {
                "year": 2027,
                "type": "EVEN",
                "startDate": "2027-01-05",
                "endDate": "2027-05-15"
              },
              "stemExceptions": [],
              "recurringSaturdaySections": ["2nd Yr CSE-A"],
              "migrations": [],
              "subjects": { "EVEN101": "Even Semester Only Subject" },
              "faculty": {},
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 2,
                  "room": "501",
                  "subject": "EVEN101",
                  "section": "2nd Yr CSE-A",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                }
              ]
            }
            """.trimIndent(),
        )
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(evenBundle)

        val deferredRepo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val seedVm = SeedViewModel(
            attendance = attendance,
            timetables = deferredRepo,
            settings = settings,
            semesters = semesters,
            clock = { LocalDate.of(2026, 8, 10) },
        )
        val seedJob = CoroutineScope(Dispatchers.IO).launch { seedVm.state.collect {} }
        try {
            pumpUntil { seedVm.state.value.loaded }
            assertTrue(seedVm.state.value.proposals.isEmpty())
            assertFalse(
                "Deferred 2027 EVEN bundle must NOT leak EVEN101 into 2026 ODD SeedScreen",
                seedVm.state.value.proposals.any { it.course.code == "EVEN101" },
            )
        } finally {
            seedJob.cancel()
        }

        // 2. Now write a SAME-semester 2026 ODD seq 2 OTA bundle adding 2nd Yr CSE-A to recurringSaturdaySections.
        val sameTermBundle = signEnvelope(
            """
            {
              "sequence": 2,
              "revision": "2026-odd-r2",
              "publishedAt": "2026-08-01T00:00:00Z",
              "termHint": {
                "year": 2026,
                "type": "ODD",
                "startDate": "2026-07-28",
                "endDate": "2026-11-20"
              },
              "stemExceptions": ["ECA-A", "ECA-B"],
              "recurringSaturdaySections": ["2nd Yr CSE-A"],
              "migrations": [],
              "subjects": { "ADEC": "ADEC" },
              "faculty": {},
              "bookings": [
                {
                  "day": "SAT",
                  "startHour": 10,
                  "units": 2,
                  "room": "204",
                  "subject": "ADEC",
                  "section": "2nd Yr CSE-A",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                }
              ]
            }
            """.trimIndent(),
        )
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(sameTermBundle)
        val sameTermRepo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val dashVm = DashboardViewModel(
            attendance = attendance,
            semesters = semesters,
            settings = settings,
            timetables = sameTermRepo,
            clock = { LocalDateTime.of(2026, 8, 3, 12, 0) }, // Aug 1, 2026 is Saturday!
        )
        pumpUntil { attendance.sessions.let { runBlocking { it.first().isNotEmpty() } } }
        val generatedDates = attendance.sessions.first().map { it.date }
        assertTrue(
            "DashboardViewModel.init must apply same-term OTA recurringSaturdaySections on Saturday 2026-08-01",
            LocalDate.of(2026, 8, 1) in generatedDates,
        )
        assertNotNull(dashVm)
    }

    @Test
    fun `H7 TimetableMigrator jumping seq 1 to seq 3 uses earliest applicable cutover instead of collapsing to seq 3`() = runBlocking {
        val oddId = database.semesterDao().insert(
            Semester(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
            ).toEntity(),
        )
        settings.setSection("2nd Yr CSE-A", null)
        val courseId = database.courseDao().insert(
            Course(
                name = "ADEC",
                code = "ADEC",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = oddId,
            ).toEntity(),
        )
        val oldPatternId = database.patternDao().insert(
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

        val seq3Bundle = signEnvelope(
            """
            {
              "sequence": 3,
              "revision": "2026-odd-r3",
              "publishedAt": "2026-10-15T00:00:00Z",
              "termHint": {
                "year": 2026,
                "type": "ODD",
                "startDate": "2026-07-28",
                "endDate": "2026-11-20"
              },
              "stemExceptions": ["ECA-A", "ECA-B"],
              "recurringSaturdaySections": [],
              "migrations": [
                {
                  "sequence": 2,
                  "effectiveFrom": "2026-09-17",
                  "renames": {},
                  "introduced": []
                },
                {
                  "sequence": 3,
                  "effectiveFrom": "2026-10-15",
                  "renames": {},
                  "introduced": ["OCTNEW"]
                }
              ],
              "subjects": { "ADEC": "ADEC", "OCTNEW": "October Elective" },
              "faculty": {},
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 2,
                  "room": "318",
                  "subject": "ADEC",
                  "section": "2nd Yr CSE-A",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                }
              ]
            }
            """.trimIndent(),
        )
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(seq3Bundle)

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val migrator = TimetableMigrator(
            context = context,
            attendance = attendance,
            timetables = repo,
            settings = settings,
            semesters = semesters,
            clock = { LocalDate.of(2026, 10, 16) },
        )
        migrator.markApplied(1)

        val plan = migrator.run()
        assertNotNull(plan)

        val patterns = attendance.patterns.first().filter { it.courseId == courseId }
        val retired = patterns.single { it.id == oldPatternId }
        val added = patterns.single { it.id != oldPatternId }
        assertEquals(LocalDate.of(2026, 9, 16), retired.effectiveTo)
        assertEquals(LocalDate.of(2026, 9, 17), added.effectiveFrom)
    }

    @Test
    fun `H8 UpdateManager allows retrying install after backing out of system package installer`() {
        val shadowPkg = shadowOf(context.packageManager)
        @Suppress("DEPRECATION")
        val pkgInfo = context.packageManager.getPackageInfo(
            context.packageName,
            PackageManager.GET_PROVIDERS or PackageManager.GET_META_DATA,
        )
        pkgInfo.versionName = "1.1"
        pkgInfo.longVersionCode = 2L
        shadowPkg.installPackage(pkgInfo)

        val manifest = UpdateManifest(
            versionName = "1.2",
            versionCode = 3L,
            apkUrl = "https://github.com/divsysx/Attendo/releases/download/v1.2/attendo-1.2.apk",
        )
        val files = UpdateFiles(context)
        val apk = files.apkFor("1.2").apply {
            parentFile?.mkdirs()
            writeBytes(byteArrayOf(0x50, 0x4b, 0x03, 0x04))
        }
        assertTrue(apk.isFile)

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val manager = UpdateManager(
            context = context,
            provider = object : UpdateProvider {
                override val channel: ReleaseChannel = ReleaseChannel.STABLE
                override suspend fun latestRelease(): UpdateManifest = manifest
            },
            files = files,
            verifier = UpdateVerifier(context),
            analytics = UsageAnalytics(context),
            store = UpdateCheckStore(context),
            scope = scope,
        )

        // Force ReadyToInstall state as after a verified download, then launch installer.
        val stateField = UpdateManager::class.java.getDeclaredField("_state").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        val mutableState = stateField.get(manager) as kotlinx.coroutines.flow.MutableStateFlow<UpdateState>
        mutableState.value = UpdateState.ReadyToInstall(manifest)

        shadowOf(context as Application).clearNextStartedActivities()
        manager.install()
        assertEquals(UpdateState.Installing(manifest), manager.state.value)
        assertNotNull("First install() must start package installer activity", shadowOf(context as Application).nextStartedActivity)

        // User backs out of "Install unknown apps" Settings toggle and taps Install again.
        manager.install()
        assertNotNull(
            "Second install() after backing out of installer must launch package installer again",
            shadowOf(context as Application).nextStartedActivity,
        )
    }

    @Test
    fun `H9 AppReset wipes preferences and directories even when offline signOut throws`() = runBlocking {
        database.semesterDao().insert(
            Semester(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
            ).toEntity(),
        )
        settings.setDisplayName("Divyansh")
        context.getSharedPreferences(CommunityIdentityStore.FILE_NAME, Context.MODE_PRIVATE)
            .edit().putString("session", "secret-token").commit()
        val backupDir = File(context.filesDir, "backup").apply { mkdirs() }
        File(backupDir, "undo.json").writeText("{}")

        val appReset = AppReset(
            context = context,
            database = { database },
            settings = settings,
            communityIdentity = { throw IOException("Offline during reset") },
        )

        appReset.clearEverything()

        assertTrue(database.semesterDao().all().isEmpty())
        assertNull(settings.current.displayName)
        assertTrue(
            "attendo-community prefs must be wiped even when signOut fails offline",
            context.getSharedPreferences(CommunityIdentityStore.FILE_NAME, Context.MODE_PRIVATE).all.isEmpty(),
        )
        assertFalse(backupDir.exists())
    }

    @Test
    fun `M1 RolloverViewModel clears pending TimetableMigrationNotice and CourseEditorViewModel exits when course deleted`() = runBlocking {
        val odd = Semester(
            year = 2026,
            type = SemesterType.ODD,
            startDate = LocalDate.of(2026, 7, 28),
            endDate = LocalDate.of(2026, 11, 20),
        )
        val oddId = database.semesterDao().insert(odd.toEntity())
        val courseId = database.courseDao().insert(
            Course(
                name = "ADEC",
                code = "ADEC",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = oddId,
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
        settings.setSection("2nd Yr CSE-A", null)

        // Trigger a migration notice on seq 2 (2026 ODD) first.
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(
            signEnvelope(
                """
                {
                  "sequence": 2,
                  "revision": "2026-odd-r2",
                  "publishedAt": "2026-10-01T00:00:00Z",
                  "termHint": {
                    "year": 2026,
                    "type": "ODD",
                    "startDate": "2026-07-28",
                    "endDate": "2026-11-20"
                  },
                  "stemExceptions": [],
                  "recurringSaturdaySections": [],
                  "migrations": [{ "sequence": 2, "effectiveFrom": "2026-10-05", "renames": {}, "introduced": [] }],
                  "subjects": { "ADEC": "ADEC" },
                  "faculty": {},
                  "bookings": [
                    { "day": "MON", "startHour": 9, "units": 2, "room": "318", "subject": "ADEC", "section": "2nd Yr CSE-A", "faculty": null, "kind": "L", "batch": null }
                  ]
                }
                """.trimIndent(),
            ),
        )
        val repo1 = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val migrator = TimetableMigrator(
            context = context,
            attendance = attendance,
            timetables = repo1,
            settings = settings,
            semesters = semesters,
            clock = { LocalDate.of(2026, 10, 10) },
        )
        migrator.markApplied(1)
        migrator.run()
        assertNotNull("Precondition: migrationNotice should be active", migrator.migrationNotice.value)

        // Open CourseEditorViewModel on the existing course before rollover deletes it.
        val editorVm = CourseEditorViewModel(attendance, settings, courseId)
        val editorJob = CoroutineScope(Dispatchers.IO).launch { editorVm.state.collect {} }
        pumpUntil { editorVm.state.value.loaded && editorVm.state.value.code == "ADEC" }

        // Now deliver 2027 EVEN seq 3 OTA and roll over!
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(
            signEnvelope(
                """
                {
                  "sequence": 3,
                  "revision": "2027-even-r1",
                  "publishedAt": "2027-01-02T00:00:00Z",
                  "termHint": {
                    "year": 2027,
                    "type": "EVEN",
                    "startDate": "2027-01-05",
                    "endDate": "2027-05-15"
                  },
                  "stemExceptions": [],
                  "recurringSaturdaySections": [],
                  "migrations": [],
                  "subjects": { "EVEN101": "Even 101" },
                  "faculty": {},
                  "bookings": [
                    { "day": "MON", "startHour": 9, "units": 2, "room": "101", "subject": "EVEN101", "section": "2nd Yr CSE-A", "faculty": null, "kind": "L", "batch": null }
                  ]
                }
                """.trimIndent(),
            ),
        )
        val repo2 = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val rolloverRepo = RolloverRepository(database, settings, attendance)
        val backupRepo = BackupRepository(
            database = database,
            settings = settings,
            appVersion = AppVersion("1.3", 4),
            safety = SafetySnapshotStore(File(context.filesDir, "backup")),
        )
        val rolloverVm = RolloverViewModel(
            semesters = semesters,
            rollover = rolloverRepo,
            backup = backupRepo,
            documents = DocumentStore(context.contentResolver),
            timetables = repo2,
            timetableMigration = migrator,
            attendance = attendance,
        )

        try {
            pumpUntil { rolloverVm.state.value is RolloverUiState.Required }
            rolloverVm.rollOver()
            pumpUntil { rolloverVm.state.value is RolloverUiState.Idle }

            assertNull("Rollover must dismiss stale previous-semester migrationNotice", migrator.migrationNotice.value)

            // Editor whose course was deleted by rollover must auto-exit (saved = true) and ignore addSlot without FK crash.
            pumpUntil { editorVm.state.value.saved }
            assertTrue("CourseEditorViewModel must mark saved/dismiss when backing course disappears", editorVm.state.value.saved)
            editorVm.addSlot(SlotDraft(dayOfWeek = DayOfWeek.TUESDAY, startHour = 10, units = 1))
            shadowOf(Looper.getMainLooper()).idle()
        } finally {
            editorJob.cancel()
        }
    }

    @Test
    fun `M2 SeedViewModel detects clashes against existing active courses and allows re-seeding archived courses`() = runBlocking {
        val semId = database.semesterDao().insert(
            Semester(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
            ).toEntity(),
        )
        // Active lowercase "depv" on Friday 13:00-15:00, plus archived "EDC".
        val depvId = database.courseDao().insert(
            Course(
                name = "Device Physics",
                code = "depv",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = semId,
            ).toEntity(),
        )
        database.patternDao().insert(
            SessionPattern(
                courseId = depvId,
                dayOfWeek = DayOfWeek.FRIDAY,
                startHour = 13,
                units = 2,
                kind = SessionKind.LECTURE,
                room = "202",
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ).toEntity(),
        )
        database.courseDao().insert(
            Course(
                name = "Archived EDC",
                code = "EDC",
                targetPercent = Percent.DEFAULT_TARGET,
                archived = true,
                semesterId = semId,
            ).toEntity(),
        )

        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(
            signEnvelope(
                """
                {
                  "sequence": 2,
                  "revision": "2026-odd-r2",
                  "publishedAt": "2026-08-01T00:00:00Z",
                  "termHint": {
                    "year": 2026,
                    "type": "ODD",
                    "startDate": "2026-07-28",
                    "endDate": "2026-11-20"
                  },
                  "stemExceptions": [],
                  "recurringSaturdaySections": [],
                  "migrations": [],
                  "subjects": { "EDC": "EDC", "DEPV": "Device Physics", "MED": "Medical Electronics" },
                  "faculty": {},
                  "bookings": [
                    { "day": "MON", "startHour": 9, "units": 2, "room": "201", "subject": "EDC", "section": "2nd Yr ECE-A", "faculty": null, "kind": "L", "batch": null },
                    { "day": "FRI", "startHour": 13, "units": 2, "room": "202", "subject": "DEPV", "section": "2nd Yr ECE-A", "faculty": null, "kind": "L", "batch": null },
                    { "day": "FRI", "startHour": 13, "units": 2, "room": "203", "subject": "MED", "section": "2nd Yr ECE-A", "faculty": null, "kind": "L", "batch": null }
                  ]
                }
                """.trimIndent(),
            ),
        )

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val vm = SeedViewModel(
            attendance = attendance,
            timetables = repo,
            settings = settings,
            semesters = semesters,
            clock = { LocalDate.of(2026, 8, 10) },
        )
        val job = CoroutineScope(Dispatchers.IO).launch { vm.state.collect {} }
        try {
            pumpUntil { vm.state.value.loaded }
            vm.setSection("2nd Yr ECE-A")
            pumpUntil { vm.state.value.section == "2nd Yr ECE-A" && vm.state.value.proposals.isNotEmpty() }

            val st = vm.state.value
            val edcProposal = st.proposals.single { it.course.code == "EDC" }
            val depvProposal = st.proposals.single { it.course.code == "DEPV" }
            assertFalse("Archived EDC should remain seedable", st.isTracked(edcProposal))
            assertTrue("Lowercase active depv must match DEPV as already tracked", st.isTracked(depvProposal))
            assertTrue(
                "MED on Fri 13-15 must report a clash against already-tracked depv, got ${st.clashes}",
                st.clashes.any { it.dayOfWeek == DayOfWeek.FRIDAY && it.startHour == 13 },
            )

            vm.apply()
            pumpUntil { vm.state.value.created != null }
            assertFalse("canApply must turn false once seeding completed", vm.state.value.canApply)
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `M5 Rollover and Dashboard CSV export scoped semester window while Backup exports full install`() = runBlocking {
        val odd = Semester(
            year = 2026,
            type = SemesterType.ODD,
            startDate = LocalDate.of(2026, 7, 28),
            endDate = LocalDate.of(2026, 11, 20),
        )
        val oddId = database.semesterDao().insert(odd.toEntity())
        val adecId = database.courseDao().insert(
            Course(name = "ADEC", code = "ADEC", targetPercent = Percent.DEFAULT_TARGET, semesterId = oddId).toEntity(),
        )
        val archivedId = database.courseDao().insert(
            Course(name = "Archived", code = "ARCH", targetPercent = Percent.DEFAULT_TARGET, archived = true, semesterId = oddId).toEntity(),
        )
        // Student joined on 2026-09-01 (PERSONAL basis).
        settings.setJoiningDate(LocalDate.of(2026, 9, 1))
        settings.setAttendanceBasis(AttendanceBasis.PERSONAL)

        // 1. Pre-join session (2026-08-03) -> excluded from Dashboard/Rollover CSV, kept in Backup CSV
        database.sessionDao().insert(
            ClassSession(
                courseId = adecId,
                date = LocalDate.of(2026, 8, 3),
                startHour = 9,
                unitsPlanned = 2,
                unitsMask = UnitMask.allPresent(2),
                status = SessionStatus.HELD,
                kind = SessionKind.LECTURE,
                approvedAt = Instant.parse("2026-08-03T12:00:00Z"),
            ).toEntity(),
        )
        // 2. In-window active session (2026-09-07) -> included everywhere
        database.sessionDao().insert(
            ClassSession(
                courseId = adecId,
                date = LocalDate.of(2026, 9, 7),
                startHour = 9,
                unitsPlanned = 2,
                unitsMask = UnitMask.allPresent(2),
                status = SessionStatus.HELD,
                kind = SessionKind.LECTURE,
                approvedAt = Instant.parse("2026-09-07T12:00:00Z"),
            ).toEntity(),
        )
        // 3. Archived course session (2026-09-08) -> excluded from Dashboard/Rollover CSV, kept in Backup CSV
        database.sessionDao().insert(
            ClassSession(
                courseId = archivedId,
                date = LocalDate.of(2026, 9, 8),
                startHour = 11,
                unitsPlanned = 1,
                unitsMask = UnitMask.allPresent(1),
                status = SessionStatus.HELD,
                kind = SessionKind.LECTURE,
                approvedAt = Instant.parse("2026-09-08T12:00:00Z"),
            ).toEntity(),
        )

        val dashFile = File(context.cacheDir, "dash.csv")
        val rolloverFile = File(context.cacheDir, "rollover.csv")
        val backupFile = File(context.cacheDir, "backup.csv")

        val docs = DocumentStore(context.contentResolver)
        val safety = SafetySnapshotStore(File(context.filesDir, "backup"))
        val backupRepo = BackupRepository(database, settings, AppVersion("1.3", 4), safety)
        val rolloverRepo = RolloverRepository(database, settings, attendance)

        val dashVm = DashboardViewModel(
            attendance = attendance,
            semesters = semesters,
            settings = settings,
            backup = backupRepo,
            documents = docs,
            clock = { LocalDateTime.of(2026, 11, 25, 10, 0) },
        )
        val dashJob = CoroutineScope(Dispatchers.IO).launch { dashVm.state.collect {} }
        try {
            pumpUntil { dashVm.state.value.loaded && dashVm.state.value.semester != null }
            dashVm.exportCsv(Uri.fromFile(dashFile))
            pumpUntil { dashVm.csvExportState.value is DashboardCsvExportState.Notice }
        } finally {
            dashJob.cancel()
        }

        // Prepare new-semester OTA so RolloverViewModel enters Required.
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(
            signEnvelope(
                """
                {
                  "sequence": 2,
                  "revision": "2027-even-r1",
                  "publishedAt": "2027-01-02T00:00:00Z",
                  "termHint": { "year": 2027, "type": "EVEN", "startDate": "2027-01-05", "endDate": "2027-05-15" },
                  "stemExceptions": [],
                  "recurringSaturdaySections": [],
                  "migrations": [],
                  "subjects": { "E1": "Even 1" },
                  "faculty": {},
                  "bookings": [{ "day": "MON", "startHour": 9, "units": 2, "room": "101", "subject": "E1", "section": "2nd Yr CSE-A", "faculty": null, "kind": "L", "batch": null }]
                }
                """.trimIndent(),
            ),
        )
        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
        val rolloverVm = RolloverViewModel(
            semesters = semesters,
            rollover = rolloverRepo,
            backup = backupRepo,
            documents = docs,
            timetables = repo,
            attendance = attendance,
        )
        pumpUntil { rolloverVm.state.value is RolloverUiState.Required }
        rolloverVm.exportCsv(Uri.fromFile(rolloverFile))
        pumpUntil { rolloverVm.state.value is RolloverUiState.Notice }

        val backupVm = BackupViewModel(
            backup = backupRepo,
            documents = docs,
            checkpoint = {},
            attendance = attendance,
            settings = settings,
            androidBackup = AndroidBackupStore(context),
            appReset = AppReset(context, { database }, settings),
            rollover = rolloverRepo,
            semesters = semesters,
        )
        pumpUntil { backupVm.state.value.loaded }
        backupVm.exportCsv(Uri.fromFile(backupFile))
        pumpUntil { !backupVm.state.value.busy && backupVm.state.value.notice != null }

        val dashCsv = dashFile.readText(Charsets.UTF_8)
        val rolloverCsv = rolloverFile.readText(Charsets.UTF_8)
        val fullCsv = backupFile.readText(Charsets.UTF_8)

        assertTrue(dashCsv.startsWith("\uFEFF"))
        assertTrue(rolloverCsv.startsWith("\uFEFF"))
        assertTrue(fullCsv.startsWith("\uFEFF"))

        assertFalse("Dashboard CSV must exclude pre-joinedOn session", dashCsv.contains("2026-08-03"))
        assertFalse("Dashboard CSV must exclude archived course", dashCsv.contains("ARCH"))
        assertTrue("Dashboard CSV must include windowed session", dashCsv.contains("2026-09-07"))

        assertEquals("Rollover CSV and Dashboard CSV must match on the finishing semester", dashCsv, rolloverCsv)

        assertTrue("BackupScreen full CSV must keep pre-joinedOn session", fullCsv.contains("2026-08-03"))
        assertTrue("BackupScreen full CSV must keep archived course session", fullCsv.contains("ARCH"))
        assertTrue("BackupScreen full CSV must keep active session", fullCsv.contains("2026-09-07"))
    }

    @Test
    fun `M6 HttpClient rejects cleartext http URLs on getText and download`() = runBlocking {
        ServerSocket(0).use { server ->
            val port = server.localPort
            val worker = thread(isDaemon = true) {
                repeat(2) {
                    runCatching {
                        server.accept().use { sock ->
                            sock.getOutputStream().write(
                                "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello".toByteArray(),
                            )
                            sock.getOutputStream().flush()
                        }
                    }
                }
            }

            val client = HttpClient()
            val text = client.getText("http://127.0.0.1:$port/release.json")
            val target = File(context.cacheDir, "evil.apk")
            val downloaded = client.download("http://127.0.0.1:$port/evil.apk", target) { _, _ -> }

            assertNull("HttpClient.getText must reject cleartext http:// URLs", text)
            assertFalse("HttpClient.download must reject cleartext http:// URLs", downloaded)
            assertFalse(target.exists())
            worker.interrupt()
        }
    }

    @Test
    fun `M6 GitHubApi fails closed when published sha256 sidecar cannot be fetched`() = runBlocking {
        val releaseJson = """
            {
              "tag_name": "v1.3",
              "name": "Attendo 1.3 (4)",
              "body": "Release notes",
              "assets": [
                {
                  "name": "attendo-1.3.apk",
                  "size": 1000,
                  "browser_download_url": "https://127.0.0.1:1/attendo-1.3.apk"
                },
                {
                  "name": "attendo-1.3.apk.sha256",
                  "size": 96,
                  "browser_download_url": "https://127.0.0.1:1/attendo-1.3.apk.sha256"
                }
              ]
            }
        """.trimIndent()
        val parsed = GitHubReleaseParser.parseLatest(releaseJson).getOrThrow()
        val api = GitHubApi()
        val method = GitHubApi::class.java.declaredMethods.single { it.name == "withChecksum" }.apply {
            isAccessible = true
        }
        val resolved = kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn<UpdateManifest?> { cont ->
            method.invoke(api, parsed, cont)
        }
        assertNull(
            "GitHubApi.withChecksum must fail closed when a published .sha256 sidecar fails to fetch",
            resolved,
        )
    }
}

@Implements(PdfDocument::class)
class TestShadowPdfDocument {
    private var closed = false

    @Implementation
    protected fun __constructor__() = Unit

    @Implementation
    protected fun startPage(pageInfo: PdfDocument.PageInfo): PdfDocument.Page {
        check(!closed) { "document is closed!" }
        val bitmap = Bitmap.createBitmap(pageInfo.pageWidth, pageInfo.pageHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvases += canvas
        val ctor = PdfDocument.Page::class.java.getDeclaredConstructor(
            Canvas::class.java,
            PdfDocument.PageInfo::class.java,
        ).apply { isAccessible = true }
        return ctor.newInstance(canvas, pageInfo)
    }

    @Implementation
    protected fun finishPage(page: PdfDocument.Page) {
        check(!closed) { "document is closed!" }
    }

    @Implementation
    protected fun writeTo(out: OutputStream) {
        check(!closed) { "document is closed!" }
        out.write("%PDF-1.4\n%%EOF\n".toByteArray(Charsets.US_ASCII))
    }

    @Implementation
    protected fun close() {
        closed = true
    }

    companion object {
        val canvases = mutableListOf<Canvas>()
        fun reset() {
            canvases.clear()
        }
    }
}
