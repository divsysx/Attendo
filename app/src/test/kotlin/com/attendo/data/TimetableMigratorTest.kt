package com.attendo.data

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.json.CanonicalJson
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern
import com.attendo.core.model.SessionStatus
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.toEntity
import com.attendo.data.update.ConditionalTextResponse
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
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
class TimetableMigratorTest {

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
        context.getSharedPreferences(TimetableMigrator.FILE_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        context.getSharedPreferences(SettingsStore.FILE_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()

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
        database.close()
    }

    private fun writeActiveBundle(
        sequence: Int,
        revision: String,
        termYear: Int,
        termType: String,
        termStart: String,
        termEnd: String,
        room: String,
        effectiveFrom: String = "2026-10-05",
    ) {
        val payload = """
            {
              "sequence": $sequence,
              "revision": "$revision",
              "publishedAt": "2026-10-01T00:00:00Z",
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
              "subjects": { "ADEC": "Analog and Digital Electronic Circuits" },
              "faculty": { "RHS": "Dr. R.H. Sharma" },
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 2,
                  "room": "$room",
                  "subject": "ADEC",
                  "section": "2nd Yr CSE-A",
                  "faculty": "RHS",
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
        val envelope = """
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
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(envelope)
    }

    private suspend fun seedOddSemesterWithAdec(room: String = "204"): Long {
        val semId = database.semesterDao().insert(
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
                name = "Analog and Digital Electronic Circuits",
                code = "ADEC",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = semId,
            ).toEntity().copy(cloudId = "course-adec-cloud-id"),
        )
        database.patternDao().insert(
            SessionPattern(
                courseId = courseId,
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 2,
                kind = SessionKind.LECTURE,
                room = room,
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ).toEntity(),
        )
        return courseId
    }

    @Test
    fun `baseline v1_2 to v1_3 pending rollover touches zero records and shows no banner`() = runBlocking {
        seedOddSemesterWithAdec(room = "OLD-ROOM")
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
        )

        val result = migrator.run()

        assertNull(result)
        assertEquals(0, migrator.appliedSequence)
        assertNull(migrator.migrationNotice.value)
        val patterns = attendance.patterns.first()
        assertEquals(1, patterns.size)
        assertEquals("OLD-ROOM", patterns.single().room)
        assertNull(patterns.single().effectiveTo)
    }

    @Test
    fun `new semester OTA does not wipe or migrate existing courses`() = runBlocking {
        seedOddSemesterWithAdec(room = "204")
        writeActiveBundle(
            sequence = 2,
            revision = "2027-even-r1",
            termYear = 2027,
            termType = "EVEN",
            termStart = "2027-01-12",
            termEnd = "2027-05-05",
            room = "500",
            effectiveFrom = "2027-01-12",
        )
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
        )
        migrator.markApplied(1)

        val result = migrator.run()

        assertNull(result)
        assertEquals(1, migrator.appliedSequence)
        assertNull(migrator.migrationNotice.value)
        val patterns = attendance.patterns.first()
        assertEquals(1, patterns.size)
        assertEquals("204", patterns.single().room)
    }

    @Test
    fun `mid-semester revision pulls before migrating, preserves HELD history, and shows one-time dismissible banner`() = runBlocking {
        val courseId = seedOddSemesterWithAdec(room = "204")
        val patternId = attendance.patterns.first().single().id
        // Record a HELD session on Monday 28 Sep 2026 (before cutover 5 Oct 2026).
        attendance.syncSessions(AcademicCalendar(LocalDate.of(2026, 7, 28), LocalDate.of(2026, 11, 20)), LocalDate.of(2026, 10, 12))
        val heldSession = attendance.sessions.first().first { it.date == LocalDate.of(2026, 9, 28) }
        attendance.markPresent(heldSession)

        // Web rollover can leave a previous course with the same code and an open pattern.
        val previous = database.semesterDao().insert(
            Semester(
                year = 2026, type = SemesterType.EVEN,
                startDate = LocalDate.of(2026, 1, 5), endDate = LocalDate.of(2026, 5, 15),
            ).toEntity(),
        )
        val previousCourse = attendance.addCourse(Course(name = "Previous ADEC", code = "ADEC", semesterId = previous))
        val previousSlot = attendance.addPattern(
            SessionPattern(
                courseId = previousCourse, dayOfWeek = DayOfWeek.MONDAY, startHour = 9, units = 2,
                room = "OLD", effectiveFrom = LocalDate.of(2026, 1, 5),
            ),
        )

        writeActiveBundle(
            sequence = 2,
            revision = "2026-odd-r2",
            termYear = 2026,
            termType = "ODD",
            termStart = "2026-07-28",
            termEnd = "2026-11-20",
            room = "318",
            effectiveFrom = "2026-10-05",
        )

        var pullCalled = 0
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
            pullBeforeMigration = { pullCalled++ },
            clock = { LocalDate.of(2026, 10, 12) },
        )
        migrator.markApplied(1)

        val plan = migrator.run()

        assertNotNull(plan)
        assertEquals(1, pullCalled)
        assertEquals(2, migrator.appliedSequence)

        val untouched = database.patternDao().forCourse(previousCourse).single()
        assertEquals(previousSlot, untouched.id)
        assertNull(untouched.effectiveTo)

        // Old pattern retired on 4 Oct, new pattern open from 5 Oct in room 318.
        val patterns = attendance.patterns.first().filter { it.courseId == courseId }
        assertEquals(2, patterns.size)
        val retired = patterns.single { it.id == patternId }
        assertEquals(LocalDate.of(2026, 10, 4), retired.effectiveTo)
        val added = patterns.single { it.id != patternId }
        assertEquals("318", added.room)
        assertEquals(LocalDate.of(2026, 10, 5), added.effectiveFrom)

        // HELD history before cutover is untouched.
        val preserved = attendance.sessions.first().single { it.id == heldSession.id }
        assertEquals(SessionStatus.HELD, preserved.status)
        assertEquals(2, preserved.unitsAttended)

        // One-time banner emitted and stays dismissed across instances.
        val notice = migrator.migrationNotice.value
        assertNotNull(notice)
        assertEquals(2, notice?.sequence)
        assertEquals(LocalDate.of(2026, 10, 5), notice?.effectiveFrom)
        assertEquals(1, notice?.slotsMoved)

        migrator.dismissNotice(2)
        assertNull(migrator.migrationNotice.value)

        val recreated = TimetableMigrator(
            context = context,
            attendance = attendance,
            timetables = repo,
            settings = settings,
            semesters = semesters,
        )
        assertNull(recreated.migrationNotice.value)
    }

    @Test
    fun `mid-semester seq 2 to seq 3 emits Dashboard TimetableMigrationNotice even when user section slots are unchanged`() = runBlocking {
        // Seed 2027 EVEN semester with ADEC in room 204 under seq 2.
        val semId = database.semesterDao().insert(
            Semester(
                year = 2027,
                type = SemesterType.EVEN,
                startDate = LocalDate.of(2026, 12, 23),
                endDate = LocalDate.of(2027, 4, 30),
            ).toEntity(),
        )
        settings.setTermDates(LocalDate.of(2026, 12, 23), LocalDate.of(2027, 4, 30), notifyWrite = false)
        settings.setSection("2nd Yr CSE-A", null)
        val courseId = database.courseDao().insert(
            Course(
                name = "Analog and Digital Electronic Circuits",
                code = "ADEC",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = semId,
            ).toEntity().copy(cloudId = "course-adec-cloud-id"),
        )
        database.patternDao().insert(
            SessionPattern(
                courseId = courseId,
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 2,
                kind = SessionKind.LECTURE,
                room = "204",
                effectiveFrom = LocalDate.of(2026, 12, 23),
            ).toEntity(),
        )

        // seq 3 refreshes timetable in same 2027 EVEN term; ADEC stays in room 204 (e.g. another section changed).
        writeActiveBundle(
            sequence = 3,
            revision = "2027-even-r2",
            termYear = 2027,
            termType = "EVEN",
            termStart = "2026-12-23",
            termEnd = "2027-04-30",
            room = "204",
            effectiveFrom = "2027-02-10",
        )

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
            clock = { LocalDate.of(2027, 2, 12) },
        )
        migrator.markApplied(2)

        val dashboardVm = com.attendo.ui.attendance.DashboardViewModel(
            attendance = attendance,
            semesters = semesters,
            settings = settings,
            timetables = repo,
            timetableMigration = migrator,
        )

        val plan = migrator.run()

        assertNotNull(plan)
        assertEquals(3, migrator.appliedSequence)
        val notice = dashboardVm.timetableMigrationNotice.value
        assertNotNull("Expected Dashboard TimetableMigrationNotice after mid-sem seq 2 -> seq 3", notice)
        assertEquals(3, notice?.sequence)
        assertEquals(LocalDate.of(2027, 2, 10), notice?.effectiveFrom)
        assertEquals(0, notice?.slotsMoved)

        dashboardVm.dismissTimetableMigrationNotice()
        assertNull(dashboardVm.timetableMigrationNotice.value)
    }

    @Test
    fun `mid-semester room change on already-marked cutover date re-points session cleanly with tombstone and no duplicate`() = runBlocking {
        val semId = database.semesterDao().insert(
            Semester(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 12, 1),
                endDate = LocalDate.of(2026, 12, 31),
            ).toEntity(),
        )
        settings.setTermDates(LocalDate.of(2026, 12, 1), LocalDate.of(2026, 12, 31), notifyWrite = false)
        settings.setSection("2nd Yr CSE-A", null)
        val courseId = database.courseDao().insert(
            Course(
                name = "Analog and Digital Electronic Circuits",
                code = "ADEC",
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = semId,
            ).toEntity().copy(cloudId = "course-adec-cloud-id"),
        )
        val oldPatternId = database.patternDao().insert(
            SessionPattern(
                courseId = courseId,
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 2,
                kind = SessionKind.LECTURE,
                room = "R2",
                effectiveFrom = LocalDate.of(2026, 12, 1),
            ).toEntity().copy(cloudId = "pat-old-cloud-id"),
        )

        val cal = AcademicCalendar(
            termStart = LocalDate.of(2026, 12, 1),
            termEnd = LocalDate.of(2026, 12, 31),
        )
        // Generate & mark both Mon 14 Dec (before cutover) and Mon 21 Dec (on cutover) as Present
        attendance.syncSessions(cal, LocalDate.of(2026, 12, 26))
        val beforeSession = attendance.sessions.first().single { it.date == LocalDate.of(2026, 12, 14) }
        val onCutoverSession = attendance.sessions.first().single { it.date == LocalDate.of(2026, 12, 21) }
        attendance.markPresent(beforeSession)
        attendance.markPresent(onCutoverSession)

        // Stamp a cloudId on the cutover session as if it had already been synced under oldPatternId
        val syncedCutoverEntity = database.sessionDao().byId(onCutoverSession.id)!!
            .copy(cloudId = "old-session-uuid-v5", dirty = false)
        database.sessionDao().update(syncedCutoverEntity)

        // Mid-sem revision effective 2026-12-21 moves ADEC Mon 9-11 AM from room R2 -> 314
        writeActiveBundle(
            sequence = 3,
            revision = "2026-odd-r3",
            termYear = 2026,
            termType = "ODD",
            termStart = "2026-12-01",
            termEnd = "2026-12-31",
            room = "314",
            effectiveFrom = "2026-12-21",
        )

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
            clock = { LocalDate.of(2026, 12, 26) },
        )
        migrator.markApplied(2)

        val plan = migrator.run()
        assertNotNull(plan)

        val patterns = attendance.patterns.first().filter { it.courseId == courseId }
        val newPattern = patterns.single { it.id != oldPatternId }
        assertEquals("314", newPattern.room)

        // Before cutover (14 Dec) stays untouched under old pattern in room R2
        val beforeAfter = database.sessionDao().byId(beforeSession.id)!!
        assertEquals(oldPatternId, beforeAfter.patternId)
        assertEquals("R2", beforeAfter.room)

        // On cutover (21 Dec) there is ONLY ONE session, re-pointed to newPattern with room 314,
        // dirty=true, cloudId=null, and old cloudId recorded as a sync tombstone!
        val cutoverDaySessions = database.sessionDao().on(LocalDate.of(2026, 12, 21))
        assertEquals("Expected zero duplicate sessions on cutover day", 1, cutoverDaySessions.size)
        val repointed = cutoverDaySessions.single()
        assertEquals(newPattern.id, repointed.patternId)
        assertEquals("314", repointed.room)
        assertEquals(SessionStatus.HELD, repointed.status)
        assertTrue(repointed.dirty)
        assertNull(repointed.cloudId)

        val tombstonedIds = database.attendanceSyncDao().tombstonedIds("sessions")
        assertTrue("Expected tombstone for old session cloudId", "old-session-uuid-v5" in tombstonedIds)

        // DayReview dayPlan on cutover day also shows 1 stored session and 0 missing drafts
        val dayPlan = attendance.dayPlan(LocalDate.of(2026, 12, 21), cal)
        assertEquals(1, dayPlan.stored.size)
        assertTrue(dayPlan.missing.isEmpty())
    }
}
