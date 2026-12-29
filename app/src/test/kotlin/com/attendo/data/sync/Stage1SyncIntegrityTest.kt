package com.attendo.data.sync

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.backup.BackupCodec
import com.attendo.data.RestoreResult
import com.attendo.core.backup.BackupReadResult
import com.attendo.data.BackupRepository
import com.attendo.data.AppVersion
import com.attendo.core.data.SeedProposal
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern
import com.attendo.core.model.SessionStatus
import com.attendo.core.sync.AttendanceSyncPolicy
import com.attendo.core.sync.SyncTable
import com.attendo.data.AppSettings
import com.attendo.data.AttendanceRepository
import com.attendo.data.RolloverRepository
import com.attendo.data.SafetySnapshotStore
import com.attendo.data.SettingsStore
import com.attendo.data.account.AccountState
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.CourseEntity
import com.attendo.data.db.PatternEntity
import com.attendo.data.db.SemesterEntity
import com.attendo.data.db.SessionEntity
import com.attendo.data.db.toModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate

/**
 * Adversarial TDD regression suite for Stage 1 Attendance Core, Sync, Rollover & Backup invariants
 * (`C1`, `C2`, `C4`, `C6`, `C7`, `C8`, `C9`, `L2`).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class Stage1SyncIntegrityTest {

    private lateinit var context: Context
    private lateinit var db: AttendoDatabase
    private lateinit var store: AttendanceSyncStore
    private lateinit var settings: SettingsStore
    private lateinit var attendance: AttendanceRepository
    private lateinit var rollover: RolloverRepository
    private lateinit var safety: SafetySnapshotStore
    private var nowInstant: Instant = Instant.parse("2026-10-10T10:00:00Z")

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(context, AttendoDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        store = AttendanceSyncStore(db) { nowInstant }
        settings = SettingsStore(context)
        settings.replaceAll(AppSettings(), notifyWrite = false)
        attendance = AttendanceRepository(db, now = { nowInstant })
        rollover = RolloverRepository(db, settings, attendance, clock = { LocalDate.of(2026, 10, 10) }, now = { nowInstant })
        safety = SafetySnapshotStore(File(context.filesDir, "stage1-safety-test").apply { deleteRecursively() })
    }

    @After
    fun tearDown() {
        safety.clear()
        db.close()
    }

    // ---- C1: Pull respects local tombstones & preparePush purges self-tombstones ----

    @Test
    fun `C1 pull skips rows older than or equal to a local tombstone and resurrects strictly newer ones`() = runBlocking {
        store.claimAttendance(USER_A, nowInstant)
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "Algorithms", code = "ALG", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId, cloudId = COURSE_CLOUD, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val courseModel = db.courseDao().byId(courseId)!!.toModel()

        // Delete locally at t = 5000ms (creates pending tombstone at Instant.ofEpochMilli(5000))
        nowInstant = Instant.ofEpochMilli(5_000L)
        attendance.deleteCourse(courseModel)
        assertEquals(0, db.courseDao().all().size)
        assertEquals(1, db.attendanceSyncDao().pendingTombstonesForUser(USER_A).size)

        // Pull arrives BEFORE push: server still has the deleted course at t = 2000ms (< 5000ms)
        store.applyCourses(
            listOf(
                CourseRow(
                    id = COURSE_CLOUD, userId = USER_A, semesterId = SEM_CLOUD,
                    name = "Algorithms", code = "ALG", targetBp = 7500, colorArgb = 0, archived = false,
                    clientUpdatedAt = Instant.ofEpochMilli(2_000L).toString(), revision = 10L, deletedAt = null,
                ),
            ),
        )
        assertEquals("stale remote live row must NOT resurrect locally tombstoned course", 0, db.courseDao().all().size)
        assertEquals(1, db.attendanceSyncDao().pendingTombstonesForUser(USER_A).size)

        // Now another device edits that course at t = 9000ms (> 5000ms): newer edit resurrects and clears pending tombstone!
        store.applyCourses(
            listOf(
                CourseRow(
                    id = COURSE_CLOUD, userId = USER_A, semesterId = SEM_CLOUD,
                    name = "Algorithms II", code = "ALG", targetBp = 8000, colorArgb = 0, archived = false,
                    clientUpdatedAt = Instant.ofEpochMilli(9_000L).toString(), revision = 11L, deletedAt = null,
                ),
            ),
        )
        assertEquals(1, db.courseDao().all().size)
        assertEquals("Algorithms II", db.courseDao().all().single().name)
        assertTrue(
            "superseded pending tombstone must be cleared so push does not kill resurrected row",
            db.attendanceSyncDao().pendingTombstonesForUser(USER_A).isEmpty(),
        )
    }

    @Test
    fun `C1 preparePush purges self-tombstones when an adopted live row re-owns the same cloudId`() = runBlocking {
        store.claimAttendance(USER_A, nowInstant)
        // Simulate signed-in restore / rollover under +5m clamp:
        // Tombstone recorded at t = 10_000ms for SEM_CLOUD, then pull ADOPTs a fresh local row into SEM_CLOUD at t = 12_000ms
        val oldSem = SemesterEntity(
            id = 1L, year = 2026, type = SemesterType.ODD,
            startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
            archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 5_000L, dirty = false,
        )
        store.recordDeleted(AttendanceSyncStore.DeletedRows(semesters = listOf(oldSem)), Instant.ofEpochMilli(10_000L))
        // Re-created local row adopted SEM_CLOUD at t = 12_000ms
        db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 12_000L, dirty = true,
            ),
        )

        val batch = store.preparePush(USER_A, settings.current, Instant.ofEpochMilli(12_000L))
        assertTrue(
            "preparePush must never emit a tombstone for a cloudId currently owned by a live row with >= timestamp",
            batch.tombstones.none { it.table == SyncTable.SEMESTERS && it.body.getValue("id").jsonPrimitive.content == SEM_CLOUD },
        )
        assertTrue(db.attendanceSyncDao().pendingTombstonesForUser(USER_A).isEmpty())
    }

    @Test
    fun `C1 syncSessions floors generated session timestamps at max known clientUpdatedAt`() = runBlocking {
        val futureRestoredStamp = Instant.parse("2026-10-10T12:00:00Z").toEpochMilli()
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 10, 5), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = null, clientUpdatedAt = futureRestoredStamp, dirty = true,
            ),
        )
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "OS", code = "OS", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId, cloudId = null, clientUpdatedAt = futureRestoredStamp, dirty = true,
            ),
        )
        db.patternDao().insert(
            PatternEntity(
                courseId = courseId, dayOfWeek = DayOfWeek.MONDAY, startHour = 9, units = 1,
                kind = SessionKind.LECTURE, room = null,
                effectiveFrom = LocalDate.of(2026, 10, 5), effectiveTo = null,
                cloudId = null, clientUpdatedAt = futureRestoredStamp, dirty = true,
            ),
        )

        // Device clock is 2 hours behind futureRestoredStamp
        nowInstant = Instant.parse("2026-10-10T10:00:00Z")
        val calendar = AcademicCalendar(
            termStart = LocalDate.of(2026, 10, 5),
            termEnd = LocalDate.of(2026, 12, 15),
        )
        val created = attendance.syncSessions(calendar, through = LocalDate.of(2026, 10, 6))
        assertEquals(1, created)
        val generated = db.sessionDao().all().single()
        assertTrue(
            "generated session stamp (${generated.clientUpdatedAt}) must be >= max existing stamp ($futureRestoredStamp)",
            (generated.clientUpdatedAt ?: 0L) >= futureRestoredStamp,
        )
    }

    @Test
    fun `C1 local edits and deletes under backward clock jump stamp strictly above max known clientUpdatedAt`() = runBlocking {
        store.claimAttendance(USER_A, nowInstant)
        val futureStamp = 20_000L
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = futureStamp, dirty = false,
            ),
        )
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "Compilers", code = "CMP", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId, cloudId = COURSE_CLOUD, clientUpdatedAt = futureStamp, dirty = false,
            ),
        )
        val sessId = db.sessionDao().insert(
            SessionEntity(
                courseId = courseId, patternId = null, date = LocalDate.of(2026, 9, 10),
                startHour = 11, unitsPlanned = 1, unitsMaskBits = 0, status = SessionStatus.SCHEDULED,
                cancellationReason = null, kind = SessionKind.LECTURE, room = null, note = null,
                approvedAt = null, lastEditedAt = null, movedToSessionId = null, movedFromSessionId = null,
                cloudId = "77777777-7777-4777-8777-777777777777", clientUpdatedAt = futureStamp, dirty = false,
            ),
        )

        // Device clock jumps backwards to 5_000L (< 20_000L)
        nowInstant = Instant.ofEpochMilli(5_000L)
        attendance.markPresent(attendance.sessionById(sessId)!!)
        val editedSession = db.sessionDao().byId(sessId)!!
        assertTrue(
            "edited session stamp (${editedSession.clientUpdatedAt}) must exceed $futureStamp",
            (editedSession.clientUpdatedAt ?: 0L) > futureStamp,
        )

        val afterEditMax = editedSession.clientUpdatedAt!!
        attendance.deleteCourse(db.courseDao().byId(courseId)!!.toModel())
        val tombstones = db.attendanceSyncDao().pendingTombstonesForUser(USER_A)
        assertEquals(2, tombstones.size)
        assertTrue(
            "tombstones must stamp strictly above $afterEditMax so server lww_touch accepts deletion",
            tombstones.all { it.deletedAt.toEpochMilli() > afterEditMax },
        )
    }

    // ---- C2: markPushed ignores lww_touch RETURN OLD (returnedAt > sentAt) ----

    @Test
    fun `C2 markPushed applies downward server clamp but ignores upward RETURN OLD timestamp`() = runBlocking {
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 1_000L, dirty = true,
            ),
        )
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "Networks", code = "CN", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId, cloudId = COURSE_CLOUD, clientUpdatedAt = 20_000L, dirty = true,
            ),
        )

        val batch = store.preparePush(USER_A, settings.current, Instant.ofEpochMilli(20_000L))
        store.markPushed(
            userId = USER_A,
            accepted = batch.bodies,
            acceptedTombstones = emptyList(),
            accountsAgreed = null,
            initialDone = true,
            at = Instant.ofEpochMilli(20_000L),
            clampedTimestamps = mapOf(
                // Server rejected stale semester (sent 1000, server had 9000 -> RETURN OLD echoed 9000)
                SyncTable.SEMESTERS to mapOf(SEM_CLOUD to 9_000L),
                // Server clamped future-skewed course (sent 20000, server clamped to 15000)
                SyncTable.COURSES to mapOf(COURSE_CLOUD to 15_000L),
            ),
        )

        assertEquals(
            "stale row rejected by RETURN OLD must keep its sent timestamp so next pull applies server's 9000L winner",
            1_000L,
            db.semesterDao().all().single { it.id == semId }.clientUpdatedAt,
        )
        assertEquals(
            "future-skewed row clamped downward by server must adopt clamped timestamp",
            15_000L,
            db.courseDao().byId(courseId)!!.clientUpdatedAt,
        )
    }

    // ---- C4: switchAttendanceOwner resets SettingsStore, SafetySnapshotStore & sync_state ----

    @Test
    fun `C4 switchAttendanceOwner clears SettingsStore SafetySnapshotStore and target sync state`() = runBlocking {
        store.claimAttendance(USER_A, nowInstant)
        store.ensureState(USER_A)
        store.advanceCursor(USER_A, cursor = 500L, at = nowInstant)
        // Simulate A -> B -> A where USER_B previously had cursor = 900L on this device
        store.ensureState(USER_B)
        store.advanceCursor(USER_B, cursor = 900L, at = nowInstant)

        settings.replaceAll(
            AppSettings(
                displayName = "Alice",
                section = "2nd Yr CSE-A",
                batch = "A1",
                overallTarget = Percent.ofPercent(85.0),
            ),
            notifyWrite = false,
        )
        safety.write("{\"secret\":\"alice-snapshot\"}")
        assertTrue(safety.exists())

        val accountFlow = MutableStateFlow<AccountState>(AccountState.Linked(uid = USER_B))
        val engine = AttendanceSyncEngine(
            context = context,
            database = db,
            settings = settings,
            client = null,
            accountState = accountFlow,
            validateAccount = { com.attendo.core.auth.AuthLifecycleState.VALID },
            preserveRemovedAccountAttendance = {},
            clearSafetySnapshot = { safety.clear() },
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined),
            now = { nowInstant },
        )

        engine.switchAttendanceOwner(USER_B, nowInstant)

        assertNull("User A's displayName must not leak to User B", settings.current.displayName)
        assertNull("User A's section must not leak to User B", settings.current.section)
        assertNull("User A's batch must not leak to User B", settings.current.batch)
        assertEquals(Percent.DEFAULT_TARGET, settings.current.overallTarget)
        assertFalse("User A's Undo restore snapshot must be cleared on account switch", safety.exists())

        val stateB = store.ensureState(USER_B)
        assertEquals("target user's cursor must reset to 0 so full history pulls into wiped DB", 0L, stateB.cursor)
        assertFalse(stateB.initialPushDone)
    }

    // ---- C6: Reschedule chains, replacement delete & single-batch applySessions ----

    @Test
    fun `C6 re-rescheduling A deletes previous replacement B and reopen or delete cleans whole chain`() = runBlocking {
        val courseId = attendance.addCourse(Course(name = "DSP", code = "DSP"))
        val adhocId = attendance.addAdhoc(courseId, LocalDate.of(2026, 9, 1), startHour = 9, unitsPlanned = 2)
        val original = attendance.sessionById(adhocId)!!

        // First reschedule A -> B
        attendance.reschedule(original, LocalDate.of(2026, 9, 2), newStartHour = 11)
        val afterFirst = attendance.sessionById(adhocId)!!
        val firstReplacementId = afterFirst.movedToSessionId!!
        assertNotNull(attendance.sessionById(firstReplacementId))

        // Re-reschedule A -> C directly: old replacement B must be deleted!
        attendance.reschedule(afterFirst, LocalDate.of(2026, 9, 3), newStartHour = 14)
        assertNull("old replacement B must be deleted when A is re-rescheduled to C", attendance.sessionById(firstReplacementId))
        val afterSecond = attendance.sessionById(adhocId)!!
        val secondReplacementId = afterSecond.movedToSessionId!!
        assertNotEquals(firstReplacementId, secondReplacementId)
        assertEquals(2, db.sessionDao().all().size)

        // Now chain C -> D (rescheduling the replacement itself), then reopen(A): both C and D must be deleted!
        val secondReplacement = attendance.sessionById(secondReplacementId)!!
        attendance.reschedule(secondReplacement, LocalDate.of(2026, 9, 4), newStartHour = 16)
        assertEquals(3, db.sessionDao().all().size)

        attendance.reopen(attendance.sessionById(adhocId)!!)
        assertEquals("reopening root A must delete entire replacement chain C -> D", 1, db.sessionDao().all().size)
        assertEquals(SessionStatus.SCHEDULED, attendance.sessionById(adhocId)!!.status)
    }

    @Test
    fun `C6 deleting a replacement clears movedToSessionId on the cancelled origin`() = runBlocking {
        val courseId = attendance.addCourse(Course(name = "VLSI", code = "VLSI"))
        val originId = attendance.addAdhoc(courseId, LocalDate.of(2026, 9, 1), startHour = 10, unitsPlanned = 1)
        attendance.reschedule(attendance.sessionById(originId)!!, LocalDate.of(2026, 9, 2), newStartHour = 12)

        val originMoved = attendance.sessionById(originId)!!
        val replacement = attendance.sessionById(originMoved.movedToSessionId!!)!!

        attendance.deleteSession(replacement)

        val originAfter = attendance.sessionById(originId)!!
        assertEquals(SessionStatus.CANCELLED, originAfter.status)
        assertEquals(CancellationReason.RESCHEDULED, originAfter.cancellationReason)
        assertNull("deleting replacement must clear origin.movedToSessionId", originAfter.movedToSessionId)
    }

    @Test
    fun `C6 single-batch applySessions resolves mutual movedTo and movedFrom links`() = runBlocking {
        store.applySemesters(
            listOf(
                SemesterRow(
                    id = SEM_CLOUD, userId = USER_A, year = 2026, kind = "ODD",
                    startDate = "2026-07-28", endDate = "2026-12-15", archived = false,
                    clientUpdatedAt = "2026-09-01T00:00:00Z", revision = 1L, deletedAt = null,
                ),
            ),
        )
        store.applyCourses(
            listOf(
                CourseRow(
                    id = COURSE_CLOUD, userId = USER_A, semesterId = SEM_CLOUD,
                    name = "Signals", code = "SNS", targetBp = 7500, colorArgb = 0, archived = false,
                    clientUpdatedAt = "2026-09-01T00:00:00Z", revision = 1L, deletedAt = null,
                ),
            ),
        )

        val origCloud = "22222222-3333-4444-8555-666666666666"
        val replCloud = "33333333-4444-4555-8666-777777777777"
        store.applySessions(
            listOf(
                SessionRow(
                    id = origCloud, userId = USER_A, courseId = COURSE_CLOUD, patternId = null,
                    date = "2026-09-08", startHour = 9, unitsPlanned = 2, unitsMaskBits = 0,
                    status = "CANCELLED", cancellationReason = "RESCHEDULED", kind = "LECTURE",
                    room = null, note = null, approvedAt = null, lastEditedAt = null,
                    movedToSessionId = replCloud, movedFromSessionId = null,
                    clientUpdatedAt = "2026-09-08T10:00:00Z", revision = 1L, deletedAt = null,
                ),
                SessionRow(
                    id = replCloud, userId = USER_A, courseId = COURSE_CLOUD, patternId = null,
                    date = "2026-09-09", startHour = 14, unitsPlanned = 2, unitsMaskBits = 0b11,
                    status = "HELD", cancellationReason = null, kind = "LECTURE",
                    room = null, note = null, approvedAt = null, lastEditedAt = null,
                    movedToSessionId = null, movedFromSessionId = origCloud,
                    clientUpdatedAt = "2026-09-08T10:00:00Z", revision = 2L, deletedAt = null,
                ),
            ),
        )

        val orig = db.sessionDao().byCloudId(origCloud)!!
        val repl = db.sessionDao().byCloudId(replCloud)!!
        assertEquals(repl.id, orig.movedToSessionId)
        assertEquals(orig.id, repl.movedFromSessionId)
    }

    // ---- C7: Retired + active patterns on same weekday/hour/kind survive pull ----

    @Test
    fun `C7 applyPatterns keeps both retired pattern and open-ended active pattern on same slot`() = runBlocking {
        store.applySemesters(
            listOf(
                SemesterRow(
                    id = SEM_CLOUD, userId = USER_A, year = 2026, kind = "ODD",
                    startDate = "2026-07-28", endDate = "2026-12-15", archived = false,
                    clientUpdatedAt = "2026-09-01T00:00:00Z", revision = 1L, deletedAt = null,
                ),
            ),
        )
        store.applyCourses(
            listOf(
                CourseRow(
                    id = COURSE_CLOUD, userId = USER_A, semesterId = SEM_CLOUD,
                    name = "TOC", code = "TOC", targetBp = 7500, colorArgb = 0, archived = false,
                    clientUpdatedAt = "2026-09-01T00:00:00Z", revision = 1L, deletedAt = null,
                ),
            ),
        )

        val p1Retired = "aaaaaaaa-1111-4111-8111-111111111111"
        val p2Active = "bbbbbbbb-2222-4222-8222-222222222222"
        store.applyPatterns(
            listOf(
                PatternRow(
                    id = p1Retired, userId = USER_A, courseId = COURSE_CLOUD,
                    dayOfWeek = 1, startHour = 10, units = 1, kind = "LECTURE", room = "R1",
                    effectiveFrom = "2026-07-28", effectiveTo = "2026-09-30",
                    clientUpdatedAt = "2026-10-01T00:00:00Z", revision = 1L, deletedAt = null,
                ),
                PatternRow(
                    id = p2Active, userId = USER_A, courseId = COURSE_CLOUD,
                    dayOfWeek = 1, startHour = 10, units = 1, kind = "LECTURE", room = "R2",
                    effectiveFrom = "2026-10-01", effectiveTo = null,
                    clientUpdatedAt = "2026-10-01T00:01:00Z", revision = 2L, deletedAt = null,
                ),
            ),
        )

        assertEquals("both retired and active patterns must coexist", 2, db.patternDao().all().size)
        assertNotNull(db.patternDao().byCloudId(p1Retired))
        assertNotNull(db.patternDao().byCloudId(p2Active))
    }

    // ---- C8: Fresh-install placeholder semester does not pollute pulled cloud account ----

    @Test
    fun `C8 fresh install placeholder semester stays clean until seeded and drops when cloud pulls active term`() = runBlocking {
        val even2027 = Semester(
            year = 2027,
            type = SemesterType.EVEN,
            startDate = LocalDate.of(2027, 1, 5),
            endDate = LocalDate.of(2027, 5, 15),
        )
        rollover.establishSilently(even2027)
        val placeholder = db.semesterDao().current()!!
        assertFalse("empty fresh-install placeholder must not be marked dirty before user seeds data", placeholder.dirty)

        // Sign into existing account that holds 2026 ODD in cloud: pull applies 2026 ODD and removes empty 2027 EVEN placeholder!
        store.claimAttendance(USER_A, nowInstant)
        store.applySemesters(
            listOf(
                SemesterRow(
                    id = SEM_CLOUD, userId = USER_A, year = 2026, kind = "ODD",
                    startDate = "2026-07-28", endDate = "2026-11-20", archived = false,
                    clientUpdatedAt = "2026-09-01T00:00:00Z", revision = 1L, deletedAt = null,
                ),
            ),
        )

        val remaining = db.semesterDao().all()
        assertEquals("empty 2027 EVEN placeholder must be dropped when 2026 ODD arrives from cloud", 1, remaining.size)
        assertEquals(2026, remaining.single().year)
        assertEquals(SemesterType.ODD, remaining.single().type)
    }

    @Test
    fun `C8 seeding or adding a course marks an unpushed placeholder semester dirty so it syncs`() = runBlocking {
        val odd2026 = Semester(
            year = 2026,
            type = SemesterType.ODD,
            startDate = LocalDate.of(2026, 7, 28),
            endDate = LocalDate.of(2026, 11, 20),
        )
        val established = rollover.establishSilently(odd2026)
        assertFalse(db.semesterDao().all().single { it.id == established.id }.dirty)

        attendance.applySeed(
            listOf(
                SeedProposal(
                    course = Course(name = "Maths", code = "MTH"),
                    patterns = listOf(
                        SessionPattern(
                            courseId = 0L,
                            dayOfWeek = DayOfWeek.MONDAY,
                            startHour = 9,
                            units = 1,
                            effectiveFrom = odd2026.startDate,
                        ),
                    ),
                ),
            ),
            semesterId = established.id,
        )

        val afterSeed = db.semesterDao().all().single { it.id == established.id }
        assertTrue("seeding courses into placeholder semester must mark semester dirty for sync", afterSeed.dirty)
        assertNotNull(afterSeed.clientUpdatedAt)
    }

    // ---- C9: Remote course tombstone prevents orphan session cursor wedge + merge bumps children ----

    @Test
    fun `C9 remote course tombstone is remembered so orphan child session does not defer cursor`() = runBlocking {
        store.applyCourses(
            listOf(
                CourseRow(
                    id = COURSE_CLOUD, userId = USER_A, semesterId = null,
                    name = "Deleted", code = "DEL", targetBp = 7500, colorArgb = 0, archived = false,
                    clientUpdatedAt = "2026-09-10T00:00:00Z", revision = 5L, deletedAt = "2026-09-10T00:00:00Z",
                ),
            ),
        )

        // Child session on cloud left behind without deleted_at referencing the tombstoned course:
        val applied = store.applySessions(
            listOf(
                SessionRow(
                    id = "ffffffff-ffff-4fff-8fff-ffffffffffff", userId = USER_A,
                    courseId = COURSE_CLOUD, patternId = null,
                    date = "2026-09-05", startHour = 9, unitsPlanned = 1, unitsMaskBits = 1,
                    status = "HELD", cancellationReason = null, kind = "LECTURE",
                    room = null, note = null, approvedAt = null, lastEditedAt = null,
                    movedToSessionId = null, movedFromSessionId = null,
                    clientUpdatedAt = "2026-09-05T10:00:00Z", revision = 6L, deletedAt = null,
                ),
            ),
        )

        assertNull("orphan child of remotely tombstoned course must NOT defer cursor", applied.firstDeferred)
        assertEquals(listOf(6L), applied.revisions)
    }

    @Test
    fun `C9 course SUPERSEDE marks re-parented local children dirty so cloud FKs converge`() = runBlocking {
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val localCourseId = db.courseDao().insert(
            CourseEntity(
                name = "OS", code = "OS", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId,
                cloudId = "00000000-0000-4000-8000-000000000001", clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val patId = db.patternDao().insert(
            PatternEntity(
                courseId = localCourseId, dayOfWeek = DayOfWeek.MONDAY, startHour = 9, units = 1,
                kind = SessionKind.LECTURE, room = null,
                effectiveFrom = LocalDate.of(2026, 7, 28), effectiveTo = null,
                cloudId = "11111111-1111-4111-8111-222222222222", clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val sessId = db.sessionDao().insert(
            SessionEntity(
                courseId = localCourseId, patternId = patId, date = LocalDate.of(2026, 8, 3),
                startHour = 9, unitsPlanned = 1, unitsMaskBits = 1, status = SessionStatus.HELD,
                cancellationReason = null, kind = SessionKind.LECTURE, room = null, note = null,
                approvedAt = null, lastEditedAt = null, movedToSessionId = null, movedFromSessionId = null,
                cloudId = "33333333-3333-4333-8333-444444444444", clientUpdatedAt = 1_000L, dirty = false,
            ),
        )

        val winningCourseCloud = "ffffffff-ffff-4fff-bfff-ffffffffffff"
        store.applyCourses(
            listOf(
                CourseRow(
                    id = winningCourseCloud, userId = USER_A, semesterId = SEM_CLOUD,
                    name = "Operating Systems", code = "OS", targetBp = 7500, colorArgb = 0, archived = false,
                    clientUpdatedAt = Instant.ofEpochMilli(5_000L).toString(), revision = 2L, deletedAt = null,
                ),
            ),
        )

        val updatedPattern = db.patternDao().byId(patId)!!
        val updatedSession = db.sessionDao().byId(sessId)!!
        assertTrue("pattern under superseded course must be marked dirty to re-push new course_id", updatedPattern.dirty)
        assertTrue("session under superseded course must be marked dirty to re-push new course_id", updatedSession.dirty)
        assertTrue((updatedPattern.clientUpdatedAt ?: 0L) > 5_000L)
        assertTrue((updatedSession.clientUpdatedAt ?: 0L) > 5_000L)
    }

    @Test
    fun `C9 pattern SUPERSEDE re-derives pattern-bound session cloudId and tombstones old session cloudId`() = runBlocking {
        store.claimAttendance(USER_A, nowInstant)
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "DBMS", code = "DBM", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId, cloudId = COURSE_CLOUD, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val oldPatCloud = "00000000-0000-4000-8000-0000000000aa"
        val patId = db.patternDao().insert(
            PatternEntity(
                courseId = courseId, dayOfWeek = DayOfWeek.MONDAY, startHour = 9, units = 1,
                kind = SessionKind.LECTURE, room = "R1",
                effectiveFrom = LocalDate.of(2026, 7, 28), effectiveTo = null,
                cloudId = oldPatCloud, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val sessDate = LocalDate.of(2026, 8, 3)
        val oldSessCloud = AttendanceSyncPolicy.cloudSessionId(oldPatCloud, sessDate)
        val sessId = db.sessionDao().insert(
            SessionEntity(
                courseId = courseId, patternId = patId, date = sessDate,
                startHour = 9, unitsPlanned = 1, unitsMaskBits = 1, status = SessionStatus.HELD,
                cancellationReason = null, kind = SessionKind.LECTURE, room = "R1", note = null,
                approvedAt = null, lastEditedAt = null, movedToSessionId = null, movedFromSessionId = null,
                cloudId = oldSessCloud, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )

        val winningPatCloud = "ffffffff-ffff-4fff-bfff-0000000000bb"
        store.applyPatterns(
            listOf(
                PatternRow(
                    id = winningPatCloud, userId = USER_A, courseId = COURSE_CLOUD,
                    dayOfWeek = 1, startHour = 9, units = 1, kind = "LECTURE", room = "R2",
                    effectiveFrom = "2026-07-28", effectiveTo = null,
                    clientUpdatedAt = Instant.ofEpochMilli(5_000L).toString(), revision = 2L, deletedAt = null,
                ),
            ),
        )

        val updatedSession = db.sessionDao().byId(sessId)!!
        val expectedNewSessCloud = AttendanceSyncPolicy.cloudSessionId(winningPatCloud, sessDate)
        assertEquals(expectedNewSessCloud, updatedSession.cloudId)
        assertTrue(updatedSession.dirty)
        assertTrue((updatedSession.clientUpdatedAt ?: 0L) > 5_000L)
        assertTrue(
            "superseded old session cloudId must be tombstoned so orphan cloud row disappears",
            db.attendanceSyncDao().pendingTombstonesForUser(USER_A).any {
                it.syncTable == SyncTable.SESSIONS.wireName && it.cloudId == oldSessCloud
            },
        )
    }

    private suspend fun seedSyncedSlot(): Long {
        store.claimAttendance(USER_A, nowInstant)
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "DBMS", code = "DBM", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId, cloudId = COURSE_CLOUD, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val oldPatCloud = "00000000-0000-4000-8000-0000000000aa"
        val patId = db.patternDao().insert(
            PatternEntity(
                courseId = courseId, dayOfWeek = DayOfWeek.MONDAY, startHour = 9, units = 1,
                kind = SessionKind.LECTURE, room = "R1",
                effectiveFrom = LocalDate.of(2026, 7, 28), effectiveTo = null,
                cloudId = oldPatCloud, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
        val sessDate = LocalDate.of(2026, 8, 3)
        val oldSessCloud = AttendanceSyncPolicy.cloudSessionId(oldPatCloud, sessDate)
        return db.sessionDao().insert(
            SessionEntity(
                courseId = courseId, patternId = patId, date = sessDate,
                startHour = 9, unitsPlanned = 1, unitsMaskBits = 1, status = SessionStatus.HELD,
                cancellationReason = null, kind = SessionKind.LECTURE, room = "R1", note = null,
                approvedAt = null, lastEditedAt = null, movedToSessionId = null, movedFromSessionId = null,
                cloudId = oldSessCloud, clientUpdatedAt = 1_000L, dirty = false,
            ),
        )
    }

    @Test
    fun `a linked GitHub handle stays out of attendance pushes and exports`() = runBlocking {
        seedSyncedSlot()
        val linked = AccountState.Linked(USER_A, githubUsername = "private-octocat")
        val engine = AttendanceSyncEngine(
            context, db, settings, null, MutableStateFlow(linked),
            validateAccount = { com.attendo.core.auth.AuthLifecycleState.VALID },
            preserveRemovedAccountAttendance = {}, scope = this, now = { nowInstant },
        )
        val payloads = mutableListOf<String>()
        engine.push(linked.uid, nowInstant, { _, rows ->
            payloads.addAll(rows.map { it.toString() })
            AttendanceSyncApi.PushResult.Ok()
        }, { account ->
            assertEquals(USER_A, account.getValue("user_id").jsonPrimitive.content)
            payloads.add(account.toString())
            AttendanceSyncApi.PushResult.Ok()
        })
        assertEquals(5, payloads.size) // One row per attendance table, including accounts.
        val repo = BackupRepository(db, settings, AppVersion("1", 1L), safety)
        payloads.add(repo.exportBackup())
        payloads.add(repo.exportAttendanceCsv())
        assertTrue(payloads.none { "private-octocat" in it })
    }

    @Test
    fun `restoring the same backup retains cloud identities and queues no destructive deletes`() = runBlocking {
        seedSyncedSlot()
        val repo = BackupRepository(db, settings, AppVersion("1", 1L), safety)
        val backup = (repo.read(repo.exportBackup()) as BackupReadResult.Ok).backup
        val previous = db.sessionDao().all().single().cloudId
        assertTrue(repo.restore(backup) is RestoreResult.Restored)
        val batch = store.preparePush(USER_A, settings.current, nowInstant)
        assertEquals(previous, batch.bodies.getValue(SyncTable.SESSIONS).single().cloudId)
        assertTrue(batch.tombstones.isEmpty())
    }

    @Test
    fun `a legacy cloud slot keeps its UUID even when the local attendance wins`() = runBlocking {
        val sessId = seedSyncedSlot()
        val oldPatCloud = db.patternDao().all().single().cloudId
        val local = db.sessionDao().byId(sessId)!!
        val remote = local.toRow(USER_A, COURSE_CLOUD, oldPatCloud, null, null).copy(
            id = "ffffffff-ffff-4fff-bfff-0000000000bb", unitsMaskBits = 0,
            revision = 3L, clientUpdatedAt = Instant.ofEpochMilli(500L).toString(),
        )
        store.applySessions(listOf(remote))
        val updated = db.sessionDao().byId(sessId)!!
        assertEquals(remote.id, updated.cloudId)
        assertEquals(1, updated.unitsMaskBits)
        assertTrue(updated.dirty)
        val batch = store.preparePush(USER_A, settings.current, nowInstant)
        assertEquals(remote.id, batch.bodies.getValue(SyncTable.SESSIONS).single().cloudId)
        store.applySessions(listOf(remote.copy(revision = 4L, clientUpdatedAt = nowInstant.toString())))
        assertEquals(0, db.sessionDao().byId(sessId)!!.unitsMaskBits)
    }

    @Test
    fun `a recreated slot adopts the pending deleted cloud ID before replacing it`() = runBlocking {
        val id = seedSyncedSlot()
        val local = db.sessionDao().byId(id)!!
        val remote = local.toRow(USER_A, COURSE_CLOUD, db.patternDao().all().single().cloudId, null, null)
        store.recordDeleted(AttendanceSyncStore.DeletedRows(sessions = listOf(local)), nowInstant)
        db.sessionDao().update(local.copy(cloudId = "replacement", dirty = true,
            clientUpdatedAt = nowInstant.toEpochMilli() + 1))
        store.applySessions(listOf(remote))
        val batch = store.preparePush(USER_A, settings.current, nowInstant)
        assertEquals(remote.id, batch.bodies.getValue(SyncTable.SESSIONS).single().cloudId)
        assertTrue(batch.tombstones.isEmpty())
    }

    @Test
    fun `failed second chunk leaves all deletions pending for the next push`() = runBlocking {
        val id = seedSyncedSlot()
        val row = db.sessionDao().byId(id)!!
        db.sessionDao().insertAll((1L..462L).map {
            row.copy(id = 0L, date = row.date.plusDays(it), cloudId = null, dirty = true)
        })
        val deleted = db.courseDao().all().single().copy(cloudId = "obsolete")
        store.recordDeleted(AttendanceSyncStore.DeletedRows(courses = listOf(deleted)), nowInstant)
        val engine = AttendanceSyncEngine(
            context, db, settings, null, MutableStateFlow(AccountState.Linked(uid = USER_A)),
            validateAccount = { com.attendo.core.auth.AuthLifecycleState.VALID },
            preserveRemovedAccountAttendance = {}, scope = this, now = { nowInstant },
        )
        val sizes = mutableListOf<Int>()
        val outcome = engine.push(USER_A, nowInstant, { table, chunk ->
            if (table == SyncTable.SESSIONS) sizes += chunk.size
            if (table == SyncTable.SESSIONS && sizes.size == 2) AttendanceSyncApi.PushResult.Unreachable else AttendanceSyncApi.PushResult.Ok()
        }, { AttendanceSyncApi.PushResult.Ok() })
        assertEquals(listOf(400, 63), sizes)
        assertEquals(AttendanceSyncEngine.PushOutcome.FAILED, outcome)
        assertEquals(1, db.attendanceSyncDao().pendingTombstonesForUser(USER_A).size)
        val retry = engine.push(USER_A, nowInstant, { _, _ -> AttendanceSyncApi.PushResult.Ok() },
            { AttendanceSyncApi.PushResult.Ok() })
        assertEquals(AttendanceSyncEngine.PushOutcome.CHANGED, retry)
        assertTrue(db.attendanceSyncDao().pendingTombstonesForUser(USER_A).isEmpty())
        assertEquals(463, db.sessionDao().all().size)
    }

    @Test
    fun `Android retains 463 sessions throughout a two chunk restore of legacy cloud slots`() = runBlocking {
        val id = seedSyncedSlot()
        val first = db.sessionDao().byId(id)!!
        val pattern = db.patternDao().all().single().cloudId!!
        val rows = (0L..462L).map { day ->
            first.copy(date = first.date.plusDays(day), cloudId = java.util.UUID.randomUUID().toString())
                .toRow(USER_A, COURSE_CLOUD, pattern, null, null)
                .copy(revision = day + 1, clientUpdatedAt = Instant.ofEpochMilli(2000L).toString())
        }
        store.applySessions(rows)
        assertEquals(rows.map { it.id }.toSet(), db.sessionDao().all().map { it.cloudId }.toSet())
        for (chunk in rows.chunked(400)) {
            store.applySessions(chunk.map {
                it.copy(unitsMaskBits = 0, revision = it.revision + 463L, clientUpdatedAt = nowInstant.toString())
            })
            assertEquals(463, db.sessionDao().all().size)
            assertEquals(1, db.courseDao().all().size)
        }
        assertTrue(db.sessionDao().all().all { it.unitsMaskBits == 0 })
    }

    @Test
    fun `restore rejects a course code too long to sync before replacing Room data`() = runBlocking {
        seedSyncedSlot()
        val repo = BackupRepository(db, settings, AppVersion("1", 1L), safety)
        val backup = (repo.read(repo.exportBackup()) as BackupReadResult.Ok).backup
        val course = backup.snapshot.courses.single().copy(code = "x".repeat(41))
        val result = repo.restore(backup.copy(snapshot = backup.snapshot.copy(courses = listOf(course))))
        assertTrue(result is RestoreResult.Refused)
        assertEquals("DBM", db.courseDao().all().single().code)
    }

    // ---- L2: preparePush disambiguates colliding retiredSessionCloudIds ----

    @Test
    fun `L2 preparePush disambiguates two orphan retired sessions on the same course date hour and kind`() = runBlocking {
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026, type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28), endDate = LocalDate.of(2026, 12, 15),
                archived = false, cloudId = SEM_CLOUD, clientUpdatedAt = 1_000L, dirty = true,
            ),
        )
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "Lab", code = "LAB", targetBasisPoints = 7500, colorArgb = 0,
                archived = false, semesterId = semId, cloudId = COURSE_CLOUD, clientUpdatedAt = 1_000L, dirty = true,
            ),
        )
        // Two orphan negative patternIds (-1 and -2) from backup restore on same date/hour/kind
        db.sessionDao().insert(
            SessionEntity(
                courseId = courseId, patternId = -1L, date = LocalDate.of(2026, 8, 10),
                startHour = 14, unitsPlanned = 2, unitsMaskBits = 0b11, status = SessionStatus.HELD,
                cancellationReason = null, kind = SessionKind.PRACTICAL, room = null, note = null,
                approvedAt = null, lastEditedAt = null, movedToSessionId = null, movedFromSessionId = null,
                cloudId = null, clientUpdatedAt = 1_000L, dirty = true,
            ),
        )
        db.sessionDao().insert(
            SessionEntity(
                courseId = courseId, patternId = -2L, date = LocalDate.of(2026, 8, 10),
                startHour = 14, unitsPlanned = 2, unitsMaskBits = 0b01, status = SessionStatus.HELD,
                cancellationReason = null, kind = SessionKind.PRACTICAL, room = null, note = null,
                approvedAt = null, lastEditedAt = null, movedToSessionId = null, movedFromSessionId = null,
                cloudId = null, clientUpdatedAt = 1_000L, dirty = true,
            ),
        )

        val batch = store.preparePush(USER_A, settings.current, nowInstant)
        val sessionCloudIds = batch.bodies.getValue(SyncTable.SESSIONS).map { it.cloudId }
        assertEquals(2, sessionCloudIds.size)
        assertEquals("colliding retired sessions must receive distinct cloudIds", 2, sessionCloudIds.toSet().size)
        val wire = batch.bodies.getValue(SyncTable.SESSIONS).map {
            kotlinx.serialization.json.Json.decodeFromJsonElement(SessionRow.serializer(), it.body)
        }
        db.sessionDao().deleteAll()
        store.applySessions(wire)
        val restored = db.sessionDao().all()
        assertEquals(2, restored.size)
        assertTrue(restored.all { (it.patternId ?: 0L) < 0L })
        assertEquals(2, restored.map { it.patternId }.distinct().size)
    }

    private companion object {
        const val USER_A = "11111111-1111-4111-8111-111111111111"
        const val USER_B = "22222222-2222-4222-8222-222222222222"
        const val SEM_CLOUD = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        const val COURSE_CLOUD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
    }
}
