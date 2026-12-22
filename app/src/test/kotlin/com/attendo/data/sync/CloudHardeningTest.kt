package com.attendo.data.sync

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.backup.Backup
import com.attendo.core.backup.BackupCodec
import com.attendo.core.backup.BackupMeta
import com.attendo.core.backup.BackupPreferences
import com.attendo.core.backup.BackupSnapshot
import com.attendo.core.community.CommunityObservationType
import com.attendo.core.community.CommunityReportKind
import com.attendo.core.model.AcademicCalendar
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
import com.attendo.data.AppVersion
import com.attendo.data.BackupRepository
import com.attendo.data.RestoreResult
import com.attendo.data.SafetySnapshotStore
import com.attendo.data.SettingsStore
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.CommunityOutboxEntity
import com.attendo.data.db.CourseEntity
import com.attendo.data.db.PatternEntity
import com.attendo.data.db.SemesterEntity
import com.attendo.data.db.SessionEntity
import com.attendo.ui.attendance.postTermPromptKey
import com.attendo.ui.community.reportFailureLine
import com.attendo.ui.settings.claimRefusalLine
import com.attendo.ui.settings.exportRefusalLine
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonPrimitive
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
import org.robolectric.annotation.Config
import java.io.File
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class CloudHardeningTest {

    private lateinit var context: Context
    private lateinit var db: AttendoDatabase
    private lateinit var store: AttendanceSyncStore
    private lateinit var settings: SettingsStore

    private val baseTime = Instant.parse("2026-10-01T10:00:00Z")
    private val userId = "user-a"

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        context.getSharedPreferences(SettingsStore.FILE_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()
        db = Room.inMemoryDatabaseBuilder(context, AttendoDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        store = AttendanceSyncStore(db) { baseTime }
        settings = SettingsStore(context)
    }

    @After
    fun tearDown() = db.close()

    // ---- Area 1: Merge prompt, LWW bump, clamped timestamps, restoreRemote --

    @Test
    fun `loggedOutEdits marker ignores signed-in edits, flags unsigned edits, and clears on merge`() = runBlocking {
        store.claimAttendance(userId, baseTime)

        // Signed-in edit does NOT stamp loggedOutEditsForUserId.
        store.markLoggedOutEditIfUnsigned(currentLinkedUserId = userId)
        assertFalse(store.hasLoggedOutEdits(userId))

        // Signed-out edit stamps loggedOutEditsForUserId.
        store.markLoggedOutEditIfUnsigned(currentLinkedUserId = null)
        assertTrue(store.hasLoggedOutEdits(userId))

        // Choosing KEEP_LOCAL_AND_MERGE bumps dirty rows above max remote and clears marker.
        val courseId = db.courseDao().insert(
            CourseEntity(
                name = "Algorithms",
                code = "CS301",
                targetBasisPoints = 7500,
                colorArgb = 0xFF112233.toInt(),
                archived = false,
                cloudId = "cloud-c1",
                clientUpdatedAt = baseTime.toEpochMilli() + 60_000L, // remote was ahead
                dirty = false,
            ),
        )
        val localDirtyId = db.courseDao().insert(
            CourseEntity(
                name = "OS",
                code = "CS302",
                targetBasisPoints = 8000,
                colorArgb = 0xFF445566.toInt(),
                archived = false,
                cloudId = "cloud-c2",
                clientUpdatedAt = baseTime.toEpochMilli() - 5_000L, // local edit with skewed clock
                dirty = true,
            ),
        )

        store.prepareKeepLocalAndMerge(userId, settings.current, baseTime)

        assertFalse("marker must clear so Merge prompt never re-appears", store.hasLoggedOutEdits(userId))
        val bumped = db.courseDao().byId(localDirtyId)!!
        assertTrue(bumped.dirty)
        assertTrue(
            "dirty local row must be bumped strictly above maxKnownRemote",
            bumped.clientUpdatedAt!! > db.courseDao().byId(courseId)!!.clientUpdatedAt!!,
        )
    }

    @Test
    fun `markPushed aligns local clientUpdatedAt to server clamped timestamp`() = runBlocking {
        val skewedLocal = baseTime.toEpochMilli() + 3_600_000L // +1 hour ahead
        val serverClamped = baseTime.toEpochMilli() + 300_000L // clamped to +5 min
        val id = db.courseDao().insert(
            CourseEntity(
                name = "Networks",
                code = "CS401",
                targetBasisPoints = 7500,
                colorArgb = 0xFF000000.toInt(),
                archived = false,
                cloudId = "cloud-net",
                clientUpdatedAt = skewedLocal,
                dirty = true,
            ),
        )

        store.markPushed(
            userId = userId,
            accepted = mapOf(
                SyncTable.COURSES to listOf(
                    AttendanceSyncStore.Outgoing(
                        body = kotlinx.serialization.json.JsonObject(emptyMap()),
                        id = id,
                        clientUpdatedAt = skewedLocal,
                        cloudId = "cloud-net",
                    ),
                ),
            ),
            acceptedTombstones = emptyList(),
            accountsAgreed = null,
            initialDone = false,
            at = baseTime,
            clampedTimestamps = mapOf(SyncTable.COURSES to mapOf("cloud-net" to serverClamped)),
        )

        val row = db.courseDao().byId(id)!!
        assertFalse(row.dirty)
        assertEquals(serverClamped, row.clientUpdatedAt)
    }

    @Test
    fun `restoreRemote clears accounts fingerprint, timestamp, and loggedOutEdits marker`() = runBlocking {
        store.claimAttendance(userId, baseTime)
        store.markLoggedOutEditIfUnsigned(null)
        store.ensureState(userId)
        db.attendanceSyncDao().recordAccounts(userId, baseTime.toEpochMilli(), "fp-1")

        store.restoreRemote(userId)

        assertFalse(store.hasLoggedOutEdits(userId))
        val state = store.stateOrNull(userId)!!
        assertEquals(0L, state.cursor)
        assertNull(state.accountsClientUpdatedAt)
        assertNull(state.accountsFingerprint)
    }

    // ---- Area 2: Course & Pattern deduplication + superseded remapping ------

    @Test
    fun `applyCourses deduplicates same-code course with different cloudId and remaps children`() = runBlocking {
        val semId = db.semesterDao().insert(
            SemesterEntity(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
                archived = false,
                cloudId = "sem-1",
                clientUpdatedAt = baseTime.toEpochMilli(),
            ),
        )
        val localCourseId = db.courseDao().insert(
            CourseEntity(
                name = "Algorithms",
                code = "CS301",
                targetBasisPoints = 7500,
                colorArgb = 0xFF112233.toInt(),
                archived = false,
                semesterId = semId,
                cloudId = "course-local-uuid",
                clientUpdatedAt = baseTime.toEpochMilli() + 10_000L, // newer local
            ),
        )

        val appliedCourses = store.applyCourses(
            listOf(
                CourseRow(
                    id = "course-remote-dup",
                    userId = userId,
                    semesterId = "sem-1",
                    name = "Algorithms",
                    code = "cs301",
                    targetBp = 7500,
                    colorArgb = 0xFF112233.toInt(),
                    archived = false,
                    clientUpdatedAt = baseTime.toString(), // older remote -> KEEP_LOCAL
                    revision = 10L,
                ),
            ),
        )

        // Still only 1 course locally, and duplicate cloudId is tombstoned & mapped.
        assertEquals(1, db.courseDao().all().size)
        assertEquals(localCourseId, appliedCourses.supersededCourses["course-remote-dup"])
        assertTrue("course-remote-dup" in store.tombstonedIds(SyncTable.COURSES))

        // Pattern referencing the superseded duplicate courseId still lands on localCourseId!
        val appliedPatterns = store.applyPatterns(
            listOf(
                PatternRow(
                    id = "pat-1",
                    userId = userId,
                    courseId = "course-remote-dup",
                    dayOfWeek = DayOfWeek.MONDAY.value,
                    startHour = 10,
                    units = 1,
                    kind = SessionKind.LECTURE.name,
                    effectiveFrom = "2026-07-28",
                    clientUpdatedAt = baseTime.toString(),
                    revision = 11L,
                ),
            ),
            supersededCourses = appliedCourses.supersededCourses,
        )
        assertNull("pattern must not defer when parent was remapped", appliedPatterns.firstDeferred)
        val pat = db.patternDao().byCloudId("pat-1")!!
        assertEquals(localCourseId, pat.courseId)
    }

    // ---- Area 3 & 4: Outbox query + refusal copy ----------------------------

    @Test
    fun `pendingOutbox excludes terminal FAILED rows but keeps FROZEN rows eligible`() = runBlocking {
        val dao = db.communityDao()
        dao.upsertOutbox(
            CommunityOutboxEntity(
                idempotencyKey = "failed-row",
                kind = CommunityReportKind.ROOM_FREE_DESPITE_BUSY,
                room = "L1",
                section = null,
                subject = null,
                classDate = null,
                startHour = null,
                payloadJson = "{}",
                note = null,
                createdAt = baseTime,
                failedAttempts = 5,
                frozenAt = null,
            ),
        )
        dao.upsertOutbox(
            CommunityOutboxEntity(
                idempotencyKey = "frozen-row",
                kind = CommunityReportKind.ROOM_FREE_DESPITE_BUSY,
                room = "L2",
                section = null,
                subject = null,
                classDate = null,
                startHour = null,
                payloadJson = "{}",
                note = null,
                createdAt = baseTime,
                failedAttempts = 5,
                frozenAt = baseTime,
            ),
        )

        val pendingKeys = dao.pendingOutbox().map { it.idempotencyKey }
        assertEquals(listOf("frozen-row"), pendingKeys)
    }

    @Test
    fun `new refusal codes produce readable student copy`() {
        assertTrue(reportFailureLine("expired_offline").contains("expired", ignoreCase = true))
        assertTrue(exportRefusalLine("account_uses_sign_in").contains("GitHub", ignoreCase = true))
        assertTrue(claimRefusalLine("account_uses_sign_in").contains("GitHub", ignoreCase = true))
    }

    // ---- Area 5: Backup restore sync tombstones, retired sessions, prompt key

    @Test
    fun `backup restore tombstones old cloud rows, marks restored rows dirty, and preserves prompt dismissal`() =
        runBlocking {
            store.claimAttendance(userId, baseTime)
            store.ensureState(userId)
            db.attendanceSyncDao().recordAccounts(userId, baseTime.toEpochMilli() + 50_000L, "old-fp")

            // Seed an existing synced course that will be replaced by the backup.
            db.courseDao().insert(
                CourseEntity(
                    name = "Old Synced Course",
                    code = "OLD101",
                    targetBasisPoints = 7500,
                    colorArgb = 0xFF000000.toInt(),
                    archived = false,
                    cloudId = "old-course-cloud",
                    clientUpdatedAt = baseTime.toEpochMilli() + 50_000L,
                    dirty = false,
                ),
            )

            val sem = Semester(
                id = 1L,
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
            )
            val dismissedKey = postTermPromptKey(sem, sem.endDate)
            assertEquals("sem:2026:ODD:2026-11-20", dismissedKey)
            settings.dismissPostTermCsvPrompt(dismissedKey)

            val safetyDir = File(context.cacheDir, "hardening-safety-${System.nanoTime()}")
            val repo = BackupRepository(
                database = db,
                settings = settings,
                appVersion = AppVersion("1.0", 1L),
                safety = SafetySnapshotStore(safetyDir),
                now = { baseTime },
            )

            val restoredSnapshot = BackupSnapshot(
                courses = listOf(
                    Course(
                        id = 1L,
                        name = "Restored Course",
                        code = "RES101",
                        targetPercent = Percent.ofPercent(75.0),
                        colorArgb = 0xFF123456.toInt(),
                        semesterId = 1L,
                    ),
                ),
                patterns = listOf(
                    SessionPattern(
                        id = 1L,
                        courseId = 1L,
                        dayOfWeek = DayOfWeek.MONDAY,
                        startHour = 9,
                        units = 1,
                        kind = SessionKind.LECTURE,
                        effectiveFrom = LocalDate.of(2026, 7, 28),
                    ),
                ),
                sessions = emptyList(),
                calendar = AcademicCalendar.DEFAULT_2026_27,
                preferences = BackupPreferences(
                    overallTarget = Percent.ofPercent(75.0),
                    courseTarget = Percent.ofPercent(75.0),
                ),
                semesters = listOf(sem),
            )

            val result = repo.restore(
                Backup(
                    meta = BackupMeta(BackupCodec.FORMAT_VERSION, "1.0", 1L, baseTime),
                    snapshot = restoredSnapshot,
                ),
            )
            assertTrue(result is RestoreResult.Restored)

            // Old cloud row must be tombstoned!
            assertTrue("old-course-cloud" in store.tombstonedIds(SyncTable.COURSES))
            // Restored course must be dirty with timestamp > old maxKnownRemote!
            val restoredCourse = db.courseDao().all().single()
            assertEquals("RES101", restoredCourse.code)
            assertTrue(restoredCourse.dirty)
            assertTrue(restoredCourse.clientUpdatedAt!! > baseTime.toEpochMilli() + 50_000L)
            // Accounts fingerprint cleared so restored settings push.
            assertNull(store.stateOrNull(userId)!!.accountsFingerprint)
            // Post-term prompt dismissal preserved!
            assertEquals(dismissedKey, settings.postTermCsvPromptDismissedKey.value)
        }

    @Test
    fun `preparePush assigns deterministic retiredSessionCloudId and null pattern_id for negative patternId`() =
        runBlocking {
            val courseId = db.courseDao().insert(
                CourseEntity(
                    name = "Physics",
                    code = "PH101",
                    targetBasisPoints = 7500,
                    colorArgb = 0xFF111111.toInt(),
                    archived = false,
                    cloudId = "course-ph101",
                    clientUpdatedAt = baseTime.toEpochMilli(),
                    dirty = false,
                ),
            )
            val date = LocalDate.of(2026, 8, 10)
            val sessionId = db.sessionDao().insert(
                SessionEntity(
                    courseId = courseId,
                    patternId = -1L, // retired-slot orphan from backup restore
                    date = date,
                    startHour = 11,
                    unitsPlanned = 1,
                    unitsMaskBits = 1,
                    status = SessionStatus.HELD,
                    cancellationReason = null,
                    kind = SessionKind.LECTURE,
                    room = null,
                    note = null,
                    approvedAt = null,
                    lastEditedAt = null,
                    movedToSessionId = null,
                    movedFromSessionId = null,
                    clientUpdatedAt = baseTime.toEpochMilli(),
                    dirty = true,
                ),
            )

            val batch = store.preparePush(userId, settings.current, baseTime)
            val expectedCloudId = AttendanceSyncPolicy.retiredSessionCloudId(
                "course-ph101",
                date,
                11,
                SessionKind.LECTURE.name,
            )
            val storedSession = db.sessionDao().byId(sessionId)!!
            assertEquals(expectedCloudId, storedSession.cloudId)
            val outgoing = batch.bodies[SyncTable.SESSIONS]!!.single()
            assertEquals(expectedCloudId, outgoing.cloudId)
            assertEquals("null", outgoing.body["pattern_id"]?.toString())
            assertEquals(expectedCloudId, outgoing.body["id"]?.jsonPrimitive?.content)
        }
}
