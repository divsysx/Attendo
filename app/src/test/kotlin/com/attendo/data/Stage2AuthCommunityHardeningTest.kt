package com.attendo.data

import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import android.net.Uri
import android.os.Looper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.AppContainer
import com.attendo.core.auth.AuthLifecycleState
import com.attendo.core.community.CommunityObservationType
import com.attendo.core.community.CommunityReportKind
import com.attendo.core.community.CommunityRules
import com.attendo.core.community.ReportPayload
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionStatus
import com.attendo.data.account.AccountManager
import com.attendo.data.account.AccountState
import com.attendo.data.sync.AttendanceSyncEngine
import com.attendo.data.community.AtidCodec
import com.attendo.data.community.AtidFileStore
import com.attendo.data.community.CommunityClient
import com.attendo.data.community.CommunityIdentityStore
import com.attendo.data.community.CommunityRepository
import com.attendo.data.community.CommunitySync
import com.attendo.data.db.AttendanceSyncOwnerEntity
import com.attendo.data.db.AttendanceSyncStateEntity
import com.attendo.data.db.AttendanceSyncTombstoneEntity
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.CommunityOutboxEntity
import com.attendo.data.db.CourseEntity
import com.attendo.data.db.PatternEntity
import com.attendo.data.db.SemesterEntity
import com.attendo.data.db.SessionEntity
import com.attendo.ui.rooms.RoomDetailViewModel
import com.attendo.ui.rooms.RoomsViewModel
import com.attendo.ui.settings.AccountMessage
import com.attendo.ui.settings.AccountViewModel
import com.attendo.ui.settings.AccountSyncResult
import com.attendo.ui.settings.AccountTransitionPrompt
import com.attendo.ui.settings.transferDecisionFailureLine
import io.github.jan.supabase.auth.auth
import io.github.jan.supabase.auth.user.Identity
import io.github.jan.supabase.auth.user.UserInfo
import io.github.jan.supabase.auth.user.UserSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.datetime.Clock
import kotlinx.serialization.json.buildJsonObject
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
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.nio.charset.StandardCharsets
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.TimeZone
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.time.Duration.Companion.hours
import kotlin.time.Duration.Companion.minutes

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class Stage2AuthCommunityHardeningTest {

    private lateinit var context: Context
    private lateinit var db: AttendoDatabase
    private lateinit var originalTimeZone: TimeZone

    @Before
    fun setUp() {
        originalTimeZone = TimeZone.getDefault()
        context = ApplicationProvider.getApplicationContext()
        com.russhwolf.settings.SettingsInitializer().create(context)
        db = Room.inMemoryDatabaseBuilder(context, AttendoDatabase::class.java)
            .allowMainThreadQueries()
            .build()
    }

    @After
    fun tearDown() {
        TimeZone.setDefault(originalTimeZone)
        db.close()
    }

    @Test
    fun `failed sign out after deleting cloud data keeps the phone paused through restart`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        TestHttpServer().use { server ->
            val client = CommunityClient(server.baseUrl, "test-anon-key", context)
            try {
                for (table in listOf("semesters", "courses", "patterns", "sessions", "accounts")) {
                    server.handle("/rest/v1/$table", 200, "[]")
                }
                server.handle("/rest/v1/rpc/delete_my_cloud_data", 204, "")
                server.handle("/auth/v1/logout", 503, """{"message":"offline"}""")
                client.client.auth.importSession(UserSession(
                    accessToken = "linked-token", refreshToken = "linked-refresh",
                    expiresIn = 24.hours.inWholeSeconds, tokenType = "bearer",
                    user = UserInfo(id = "student", aud = "authenticated", identities = listOf(
                        Identity(id = "gh", identityData = buildJsonObject {}, identityId = "github-id",
                            provider = "github", userId = "student"),
                    )),
                ), autoRefresh = false)
                val manager = AccountManager(
                    client = client, identityStore = CommunityIdentityStore(context), openInBrowser = {},
                    discardLocalCommunityRows = {}, retireOutgoingIdentity = { error("unexpected retirement") },
                    withSendsBlocked = { it() }, terminateLocalAttendanceClaim = {}, scope = scope,
                )
                db.attendanceSyncDao().putOwner(AttendanceSyncOwnerEntity(userId = "student", claimedAt = Instant.now()))
                db.courseDao().insert(CourseEntity(name = "Local", code = "NEW", targetBasisPoints = 7500,
                    colorArgb = 0, archived = false, cloudId = "old"))
                fun engine() = AttendanceSyncEngine(
                    context, db, SettingsStore(context), client, MutableStateFlow(AccountState.Linked("student")),
                    validateAccount = { AuthLifecycleState.VALID }, preserveRemovedAccountAttendance = {}, scope = scope,
                )
                val vm = AccountViewModel(manager = manager, syncEngine = engine())
                vm.deleteCloudData()
                val result = awaitState(vm.state) { it.cloudClearResult != null }
                assertTrue(server.writes.contains("/auth/v1/logout"))
                assertNull(db.courseDao().all().single().cloudId)
                val restarted = engine()
                restarted.pullBeforeMigration()
                restarted.syncNow()
                assertFalse(server.writes.contains("/rest/v1/courses"))
                assertEquals(com.attendo.ui.settings.CloudClearResult.SignOutFailed, result.cloudClearResult)
                assertEquals(com.attendo.data.sync.SyncPassResult.CloudCleared("student"), restarted.syncNow())
                assertEquals(com.attendo.data.sync.SyncPassResult.Completed, restarted.syncNow(resumeFor = "student"))
                assertTrue(server.writes.contains("/rest/v1/courses"))
            } finally {
                scope.cancel()
                client.client.close()
            }
        }
    }

    @Test
    fun `interrupted returning account restore keeps every local course and session until retry`() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        TestHttpServer().use { server ->
            val client = CommunityClient(server.baseUrl, "test-anon-key", context)
            try {
                db.attendanceSyncDao().putOwner(AttendanceSyncOwnerEntity(userId = "student", claimedAt = Instant.now(),
                    loggedOutEditsForUserId = "student"))
                val course = db.courseDao().insert(CourseEntity(name = "Local", code = "NEW",
                    targetBasisPoints = 7500, colorArgb = 0, archived = false, dirty = true))
                db.sessionDao().insert(SessionEntity(courseId = course, patternId = null,
                    date = LocalDate.parse("2026-08-10"), startHour = 9, unitsPlanned = 1, unitsMaskBits = 1,
                    status = SessionStatus.HELD, kind = SessionKind.LECTURE, cancellationReason = null,
                    room = null, note = "saved", approvedAt = null, lastEditedAt = null,
                    movedToSessionId = null, movedFromSessionId = null, dirty = true))
                val courses = db.courseDao().all()
                val sessions = db.sessionDao().all()
                for (table in listOf("semesters", "patterns", "accounts")) server.handle("/rest/v1/$table", 200, "[]")
                server.handle("/rest/v1/courses", 200, """[{
                    "user_id":"student","id":"cloud","code":"ALG","name":"Algorithms",
                    "target_bp":7500,"color_argb":0,"archived":false,
                    "client_updated_at":"2026-08-01T00:00:00Z","revision":2,"deleted_at":null
                }]""")
                server.handle("/rest/v1/sessions", 503, "{}")
                val engine = AttendanceSyncEngine(
                    context, db, SettingsStore(context), client, MutableStateFlow(AccountState.Linked("student")),
                    validateAccount = { AuthLifecycleState.VALID }, preserveRemovedAccountAttendance = {}, scope = scope,
                )
                engine.withSyncPaused { engine.restoreRemote("student") }
                assertEquals(courses, db.courseDao().all())
                assertEquals(sessions, db.sessionDao().all())
                assertTrue(engine.hasLoggedOutEdits("student"))
                server.handle("/rest/v1/sessions", 200, "[]")
                engine.withSyncPaused { engine.restoreRemote("student") }
                assertEquals("ALG", db.courseDao().all().single().code)
                assertTrue(db.sessionDao().all().isEmpty())
                assertFalse(engine.hasLoggedOutEdits("student"))
                assertTrue(server.writes.isEmpty())
            } finally {
                scope.cancel()
                client.client.close()
            }
        }
    }

    @Test
    fun `empty phone prompts before restoring and cancellation leaves both copies alone`() =
        checkRestoreAfterCancel(addLocalCourse = false)

    @Test
    fun `a local edit after cancel stays paused and survives the subsequent restore`() =
        checkRestoreAfterCancel(addLocalCourse = true)

    private fun checkRestoreAfterCancel(addLocalCourse: Boolean) = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        TestHttpServer().use { server ->
            val client = CommunityClient(server.baseUrl, "test-anon-key", context)
            try {
                server.handle("/rest/v1/semesters", 200, """[{
                    "user_id":"student","id":"term","year":2026,"kind":"ODD","archived":false,
                    "start_date":"2026-07-28","end_date":"2026-12-15","revision":1,
                    "client_updated_at":"2026-08-01T00:00:00Z","deleted_at":null
                }]""")
                server.handle("/rest/v1/courses", 200, """[{
                    "user_id":"student","id":"course","semester_id":"term","code":"ALG",
                    "name":"Algorithms","target_bp":7500,"color_argb":0,"archived":false,
                    "client_updated_at":"2026-08-01T00:00:00Z","revision":2,"deleted_at":null
                }]""")
                for (table in listOf("patterns", "sessions", "accounts")) {
                    server.handle("/rest/v1/$table", 200, "[]")
                }
                fun createEngine() = AttendanceSyncEngine(
                    context, db, SettingsStore(context), client, MutableStateFlow(AccountState.Linked("student")),
                    validateAccount = { AuthLifecycleState.VALID }, preserveRemovedAccountAttendance = {},
                    scope = scope,
                )
                val engine = createEngine()
                val vm = AccountViewModel(manager = null, syncEngine = engine)
                engine.pullBeforeMigration()
                val state = awaitState(vm.state) { it.transitionPrompt != null || it.syncResult != null }
                assertEquals(AccountTransitionPrompt.RestoreFromCloud("student"), state.transitionPrompt)
                vm.cancelRestore()
                awaitState(vm.state) { it.transitionPrompt == null && it.syncResult == AccountSyncResult.Paused }
                // Startup may add a clean timetable placeholder even after clearing all data.
                db.semesterDao().insert(SemesterEntity(
                    year = 2026, type = SemesterType.EVEN, archived = false,
                    startDate = LocalDate.of(2026, 1, 1), endDate = LocalDate.of(2026, 5, 1),
                ))
                db.attendanceSyncDao().recordTombstone(AttendanceSyncTombstoneEntity(
                    key = "courses:course", syncTable = "courses", cloudId = "course",
                    payloadJson = "{}", deletedAt = Instant.parse("2026-09-01T00:00:00Z"),
                ))
                engine.pullBeforeMigration()
                shadowOf(Looper.getMainLooper()).idle()
                assertNull(vm.state.value.transitionPrompt)
                assertTrue(db.courseDao().all().isEmpty())
                assertEquals(1, db.attendanceSyncDao().pendingTombstones().size)
                assertTrue(server.writes.isEmpty())
                vm.syncNow()
                awaitState(vm.state) { it.transitionPrompt is AccountTransitionPrompt.RestoreFromCloud }
                server.handle("/rest/v1/sessions", 503, "{}")
                vm.restoreFromCloud()
                awaitState(vm.state) { it.syncResult == AccountSyncResult.Unreachable }
                assertTrue("Interrupted downloads must not leave a partial restore", db.courseDao().all().isEmpty())
                assertEquals(1, db.attendanceSyncDao().pendingTombstones().size)
                server.handle("/rest/v1/sessions", 200, "[]")
                if (addLocalCourse) {
                    db.courseDao().insert(CourseEntity(
                        name = "Local", code = "NEW", targetBasisPoints = 7500, colorArgb = 0,
                        archived = false, dirty = true, clientUpdatedAt = 1000L,
                    ))
                    // A recreated engine must still honor the pause.
                    createEngine().pullBeforeMigration()
                    assertEquals(listOf("NEW"), db.courseDao().all().map { it.code })
                    assertTrue("Background sync must still be paused", server.writes.isEmpty())
                }
                vm.syncNow()
                awaitState(vm.state) { it.transitionPrompt is AccountTransitionPrompt.RestoreFromCloud }
                vm.restoreFromCloud()
                awaitState(vm.state) { it.syncResult == AccountSyncResult.Synced }
                val expected = if (addLocalCourse) listOf("ALG", "NEW") else listOf("ALG")
                assertEquals(expected, db.courseDao().all().map { it.code }.sorted())
                assertNotNull(db.semesterDao().byCloudId("term"))
                if (!addLocalCourse) assertEquals(1, db.semesterDao().all().size)
                assertTrue(db.attendanceSyncDao().pendingTombstones().isEmpty())
                assertTrue(server.writes.isEmpty())
                assertEquals(com.attendo.data.sync.SyncPassResult.Completed, engine.syncNow())
                assertTrue(server.writes.contains("/rest/v1/accounts"))
            } finally {
                scope.cancel()
                client.client.close()
            }
        }
    }

    @Test
    fun `M3 RoomsViewModel and RoomDetailViewModel use Asia Kolkata instead of OS default timezone`() = runBlocking {
        val nowInstant = Instant.now()
        val istDate = nowInstant.atZone(CommunityRules.CAMPUS_ZONE).toLocalDate()
        val divergingZone = listOf(
            ZoneId.of("Etc/GMT+12"),
            ZoneId.of("Pacific/Kiritimati"),
        ).first { zone -> nowInstant.atZone(zone).toLocalDate() != istDate }

        TimeZone.setDefault(TimeZone.getTimeZone(divergingZone))

        val settings = SettingsStore(context)
        val timetables = TimetableRepository(context)
        timetables.ensureLoaded()

        val roomsVm = RoomsViewModel(timetables = timetables, settings = settings)
        val roomsState = awaitState(roomsVm.state) { it.loaded }
        val expectedIstDateAfterLoad = Instant.now().atZone(CommunityRules.CAMPUS_ZONE).toLocalDate()
        assertTrueDateMatchesCampus(roomsState.queryDate, istDate, expectedIstDateAfterLoad)

        val detailVm = RoomDetailViewModel(room = "LT-1", timetables = timetables, settings = settings)
        val detailState = awaitState(detailVm.state) { it.loaded }
        val validCampusDays = setOf(istDate.dayOfWeek, expectedIstDateAfterLoad.dayOfWeek)
        assertEquals(
            "RoomDetailViewModel.today should use Asia/Kolkata, not OS default ($divergingZone)",
            true,
            detailState.today in validCampusDays,
        )
    }

    @Test
    fun `Rooms and detail give one dated sentence after the term even when the end falls before a weekend`() = runBlocking {
        val settings = SettingsStore(context)
        settings.replaceAll(AppSettings(), notifyWrite = false)
        val timetables = TimetableRepository(context)
        timetables.ensureLoaded()
        val clock = { LocalDate.of(2027, 5, 1).atTime(10, 0) }
        val list = RoomsViewModel(timetables, settings, clock = clock)
        val detail = RoomDetailViewModel("204", timetables, settings, clock = clock)
        val expected = "Semester ended on 30 Apr 2027."
        assertEquals(expected, awaitState(list.state) { it.loaded }.nonTeachingReason)
        assertEquals(expected, awaitState(detail.state) { it.loaded }.nonTeachingReason)
    }

    @Test
    fun `Rooms applies the shorter active semester to a picked day and room details during deferral`() = runBlocking {
        val end = LocalDate.of(2026, 11, 18)
        db.semesterDao().insert(SemesterEntity(
            year = 2026, type = SemesterType.ODD, startDate = LocalDate.of(2026, 7, 28),
            endDate = end, archived = false,
        ))
        val semesters = SemesterRepository(db)
        val settings = SettingsStore(context)
        settings.setTermDates(LocalDate.of(2026, 7, 28), LocalDate.of(2026, 11, 20))
        val timetables = TimetableRepository(context)
        timetables.ensureLoaded()
        val list = RoomsViewModel(timetables, settings, semesters = semesters) { end.atTime(10, 0) }
        assertFalse(awaitState(list.state) { it.loaded }.isNonTeachingDay)
        list.setDay(DayOfWeek.THURSDAY)
        val picked = awaitState(list.state) { it.queryDate == end.plusDays(1) }
        assertEquals("Semester ended on 18 Nov 2026.", picked.nonTeachingReason)
        assertTrue(picked.free.isEmpty() && picked.busy.isEmpty())
        val detail = RoomDetailViewModel("204", timetables, settings, semesters = semesters) {
            end.plusDays(1).atTime(10, 0)
        }
        val state = awaitState(detail.state) { it.loaded }
        assertEquals("Semester ended on 18 Nov 2026.", state.nonTeachingReason)
        assertNull(state.statusNow)
        assertNull(state.nextSlot)
    }

    @Test
    fun `M4 AtidFileStore readFrom rejects files larger than 64 KiB`() = runBlocking {
        val store = AtidFileStore(context)
        val validSmall = File.createTempFile("small-atid-", ".atid")
        val oversized = File.createTempFile("huge-atid-", ".atid")
        try {
            validSmall.writeText("""{"format":"attendo-reporting-identity","version":1}""")
            oversized.writeBytes(ByteArray(70_000) { 'x'.code.toByte() })

            assertNotNull(store.readFrom(Uri.fromFile(validSmall)))
            assertNull(
                "Files exceeding 64 KiB must be rejected before reading unbounded bytes into heap",
                store.readFrom(Uri.fromFile(oversized)),
            )
        } finally {
            validSmall.delete()
            oversized.delete()
        }
    }

    @Test
    fun `H4 transferDecisionFailureLine maps no_pending_transfer to human-readable message`() {
        val line = transferDecisionFailureLine("no_pending_transfer")
        assertFalse(
            "Expected friendly copy instead of raw server code fallback, got: $line",
            line.contains("no_pending_transfer") || line.startsWith("The server refused"),
        )
    }

    @Test
    fun `H2 frozen outbox row hitting offline unreachable advances frozenAt without incrementing failedAttempts`() = runBlocking {
        val t0 = Instant.parse("2026-09-15T10:00:00Z")
        val tAfter16m = t0.plusSeconds(16 * 60)

        db.communityDao().upsertOutbox(
            CommunityOutboxEntity(
                idempotencyKey = "frozen-offline-1",
                kind = CommunityReportKind.ROOM_OTHER,
                room = "LT-1",
                section = null,
                subject = null,
                classDate = null,
                startHour = null,
                payloadJson = "{}",
                note = null,
                observationType = CommunityObservationType.PRESENT,
                createdAt = t0,
                failedAttempts = 0,
                lastFailureAt = t0,
                frozenAt = t0,
            ),
        )

        val client = CommunityClient(
            supabaseUrl = "http://127.0.0.1:1",
            supabasePublishableKey = "test-anon-key",
            context = context,
        )
        client.client.auth.importSession(
            UserSession(
                accessToken = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.test",
                refreshToken = "refresh-token",
                expiresIn = 24.hours.inWholeSeconds,
                tokenType = "bearer",
                user = UserInfo(
                    id = "00000000-0000-0000-0000-000000000099",
                    aud = "authenticated",
                ),
            ),
            autoRefresh = false,
        )

        val syncScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val sync = CommunitySync(
            context = context,
            database = db,
            client = client,
            scope = syncScope,
            now = { tAfter16m },
        )
        try {
            sync.drain()
            withTimeout(5_000) {
                while (true) {
                    val current = db.communityDao().allOutbox().single()
                    if (current.failedAttempts > 0 || current.frozenAt != t0) break
                    kotlinx.coroutines.delay(25)
                }
            }

            val updated = db.communityDao().allOutbox().single()
            assertEquals(
                "Frozen row must not increment failedAttempts while offline",
                0,
                updated.failedAttempts,
            )
            assertEquals(
                "Frozen row must advance frozenAt to now so scheduleNextWakeup waits 15m instead of 1s",
                tAfter16m,
                updated.frozenAt,
            )
        } finally {
            sync.stop()
            syncScope.cancel()
        }
    }

    @Test
    fun `C10 OS Auto Backup restore scrubs sync ownership cloudIds and community outbox while preserving attendance`() = runBlocking {
        context.deleteDatabase("attendo.db")
        val diskDb = AttendoDatabase.build(context)
        val semId = diskDb.semesterDao().insert(
            SemesterEntity(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 20),
                endDate = LocalDate.of(2026, 11, 30),
                archived = false,
                cloudId = "sem-cloud-1",
                clientUpdatedAt = 5000L,
                dirty = true,
            ),
        )
        val courseId = diskDb.courseDao().insert(
            CourseEntity(
                name = "Intro CS",
                code = "CS101",
                targetBasisPoints = 7500,
                colorArgb = 0xFF336699.toInt(),
                archived = false,
                semesterId = semId,
                cloudId = "course-cloud-1",
                clientUpdatedAt = 5000L,
                dirty = true,
            ),
        )
        val patternId = diskDb.patternDao().insert(
            PatternEntity(
                courseId = courseId,
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 10,
                units = 2,
                kind = SessionKind.LECTURE,
                room = "LT-1",
                effectiveFrom = LocalDate.of(2026, 7, 20),
                effectiveTo = null,
                cloudId = "pat-cloud-1",
                clientUpdatedAt = 5000L,
                dirty = true,
            ),
        )
        diskDb.sessionDao().insert(
            SessionEntity(
                courseId = courseId,
                patternId = patternId,
                date = LocalDate.of(2026, 8, 3),
                startHour = 10,
                unitsPlanned = 2,
                unitsMaskBits = 3,
                status = SessionStatus.HELD,
                cancellationReason = null,
                kind = SessionKind.LECTURE,
                room = "LT-1",
                note = null,
                approvedAt = Instant.ofEpochMilli(4000L),
                lastEditedAt = null,
                movedToSessionId = null,
                movedFromSessionId = null,
                cloudId = "sess-cloud-1",
                clientUpdatedAt = 5000L,
                dirty = true,
            ),
        )
        diskDb.attendanceSyncDao().putOwner(
            AttendanceSyncOwnerEntity(userId = "phone1-user", claimedAt = Instant.ofEpochMilli(1000L)),
        )
        diskDb.attendanceSyncDao().putState(
            AttendanceSyncStateEntity(userId = "phone1-user", cursor = 999L, initialPushDone = true),
        )
        diskDb.attendanceSyncDao().recordTombstone(
            AttendanceSyncTombstoneEntity(
                key = "phone1-user:courses:dead-course",
                syncTable = "courses",
                cloudId = "dead-course",
                payloadJson = "{}",
                deletedAt = Instant.ofEpochMilli(2000L),
                userId = "phone1-user",
            ),
        )
        diskDb.communityDao().upsertOutbox(
            CommunityOutboxEntity(
                idempotencyKey = "phone1-outbox-1",
                kind = CommunityReportKind.ROOM_OTHER,
                room = "LT-1",
                section = null,
                subject = null,
                classDate = null,
                startHour = null,
                payloadJson = "{}",
                note = "from phone 1",
                createdAt = Instant.ofEpochMilli(3000L),
            ),
        )
        diskDb.openHelper.writableDatabase.query("PRAGMA wal_checkpoint(TRUNCATE)").use { it.moveToFirst() }
        diskDb.close()

        val agent = AttendoBackupAgent()
        ContextWrapper::class.java
            .getDeclaredMethod("attachBaseContext", Context::class.java)
            .apply { isAccessible = true }
            .invoke(agent, context)
        agent.onRestoreFinished()

        val container = AppContainer(context)
        try {
            val restoredDb = container.database
            assertNull("OS restore must scrub attendance_sync_owner", restoredDb.attendanceSyncDao().owner())
            assertNull("OS restore must scrub attendance_sync_state", restoredDb.attendanceSyncDao().state("phone1-user"))
            assertTrue("OS restore must scrub tombstones", restoredDb.attendanceSyncDao().pendingTombstones().isEmpty())
            assertTrue("OS restore must scrub community_outbox", restoredDb.communityDao().allOutbox().isEmpty())

            val sem = restoredDb.semesterDao().all().single()
            assertEquals(2026, sem.year)
            assertNull(sem.cloudId)
            assertNull(sem.clientUpdatedAt)
            assertFalse(sem.dirty)

            val course = restoredDb.courseDao().all().single()
            assertEquals("CS101", course.code)
            assertNull(course.cloudId)
            assertNull(course.clientUpdatedAt)
            assertFalse(course.dirty)

            val session = restoredDb.sessionDao().all().single()
            assertEquals(SessionStatus.HELD, session.status)
            assertEquals(3, session.unitsMaskBits)
            assertNull(session.cloudId)
            assertNull(session.clientUpdatedAt)
            assertFalse(session.dirty)
        } finally {
            container.database.close()
            context.deleteDatabase("attendo.db")
        }
    }

    @Test
    fun `C5 expired JWT with user_not_found refresh refusal classifies as SERVER_ACCOUNT_GONE instead of bad_jwt`() = runBlocking {
        val server = TestHttpServer()
        server.handle("/auth/v1/token", 403, """{"code":403,"error_code":"user_not_found","msg":"User from sub claim in JWT does not exist"}""")
        server.handle("/auth/v1/user", 401, """{"code":401,"error_code":"bad_jwt","msg":"invalid JWT: token is expired"}""")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val client = CommunityClient(server.baseUrl, "test-anon-key", context)
            val expiredSession = UserSession(
                accessToken = "expired-access-token",
                refreshToken = "valid-looking-refresh-token",
                expiresIn = 0L,
                expiresAt = Clock.System.now() - 10.minutes,
                tokenType = "bearer",
                user = UserInfo(
                    id = "deleted-linked-uid",
                    aud = "authenticated",
                    identities = listOf(
                        Identity(
                            id = "gh-1",
                            identityData = buildJsonObject {},
                            identityId = "gh-id-1",
                            provider = "github",
                            userId = "deleted-linked-uid",
                        ),
                    ),
                ),
            )
            client.client.auth.sessionManager.saveSession(expiredSession)

            var terminatedUid: String? = null
            val manager = AccountManager(
                client = client,
                identityStore = CommunityIdentityStore(context),
                openInBrowser = {},
                discardLocalCommunityRows = {},
                retireOutgoingIdentity = { CommunityRepository.RetirementOutcome.Retired },
                withSendsBlocked = { it() },
                terminateLocalAttendanceClaim = { terminatedUid = it },
                scope = scope,
            )

            val lifecycle = manager.validateAccount()
            assertEquals(AuthLifecycleState.SERVER_ACCOUNT_GONE, lifecycle)
            assertEquals("deleted-linked-uid", terminatedUid)
            assertTrue(manager.accountRemoved.value)
        } finally {
            scope.cancel()
            server.close()
        }
    }

    @Test
    fun `H10 cold-start OAuth refusal notice survives until AccountViewModel subscribes and signOut clears community outbox`() = runBlocking {
        val server = TestHttpServer()
        server.handle("/auth/v1/logout", 204, "")
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val client = CommunityClient(server.baseUrl, "test-anon-key", context)
            // 1. Cold-start link refusal arrives while install holds an anonymous session
            //    before AccountViewModel has been constructed.
            client.client.auth.importSession(
                UserSession(
                    accessToken = "anon-before-link",
                    refreshToken = "anon-refresh",
                    expiresIn = 24.hours.inWholeSeconds,
                    tokenType = "bearer",
                    user = UserInfo(
                        id = "anon-user-1",
                        aud = "authenticated",
                    ),
                ),
                autoRefresh = false,
            )

            val sync = CommunitySync(context, db, client, scope)
            val repo = CommunityRepository(context, db, client, sync, scope)
            val manager = AccountManager(
                client = client,
                identityStore = CommunityIdentityStore(context),
                openInBrowser = {},
                discardLocalCommunityRows = { repo.discardLocalCommunityRows() },
                retireOutgoingIdentity = { repo.retireOutgoingIdentity(it) },
                withSendsBlocked = { sync.withSendsBlocked(it) },
                terminateLocalAttendanceClaim = {},
                scope = scope,
            )

            manager.onAuthRefused(AccountManager.IDENTITY_ALREADY_EXISTS)
            val vm = AccountViewModel(manager = manager)
            val uiState = awaitState(vm.state) { it.message != null }
            assertEquals(AccountMessage.IDENTITY_TAKEN, uiState.message)

            // 2. Linked account queues a report and signs out -> outbox must be cleared.
            client.client.auth.importSession(
                UserSession(
                    accessToken = "linked-token",
                    refreshToken = "linked-refresh",
                    expiresIn = 24.hours.inWholeSeconds,
                    tokenType = "bearer",
                    user = UserInfo(
                        id = "linked-user-1",
                        aud = "authenticated",
                        identities = listOf(
                            Identity(
                                id = "gh-1",
                                identityData = buildJsonObject {},
                                identityId = "gh-id-1",
                                provider = "github",
                                userId = "linked-user-1",
                            ),
                        ),
                    ),
                ),
                autoRefresh = false,
            )
            db.communityDao().upsertOutbox(
                CommunityOutboxEntity(
                    idempotencyKey = "unsent-before-signout",
                    kind = CommunityReportKind.ROOM_OTHER,
                    room = "203",
                    section = null,
                    subject = null,
                    classDate = null,
                    startHour = null,
                    payloadJson = "{}",
                    note = "queued under linked user",
                    createdAt = Instant.now(),
                ),
            )

            assertEquals(com.attendo.data.account.SignOutcome.SignedOut, manager.signOut())
            assertTrue(
                "signOut() must discard unsent community outbox rows belonging to the signed-out account",
                db.communityDao().allOutbox().isEmpty(),
            )
            sync.stop()
        } finally {
            scope.cancel()
            server.close()
        }
    }

    @Test
    fun `H3 anchored server clock drives Future Claim eventDate and sentAt under +10d device clock skew`() = runBlocking {
        val skewedDeviceInstant = Instant.parse("2026-09-25T05:00:00Z")
        val serverAcceptedAt = Instant.parse("2026-09-15T05:00:05Z")

        val server = TestHttpServer()
        server.handle("/rest/v1/active_observations", 200, "[]")
        server.handle("/rest/v1/verifications", 200, "[]")
        server.handle(
            "/rest/v1/rpc/my_pending_reports",
            200,
            """{"ok":true,"server_now":"2026-09-15T05:00:00Z","transfer_pending":false,"superseded":false,"claim_pending":false,"claim_replaces_identity":false,"reports":[]}""",
        )
        server.handle(
            "/rest/v1/rpc/submit_report",
            200,
            """{"ok":true,"id":"obs-skew-1","server_now":"2026-09-15T05:00:05Z"}""",
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        try {
            val client = CommunityClient(server.baseUrl, "test-anon-key", context)
            client.client.auth.importSession(
                UserSession(
                    accessToken = "anon-token",
                    refreshToken = "anon-refresh",
                    expiresIn = 24.hours.inWholeSeconds,
                    tokenType = "bearer",
                    user = UserInfo(id = "anon-1", aud = "authenticated"),
                ),
                autoRefresh = false,
            )

            val sync = CommunitySync(
                context = context,
                database = db,
                client = client,
                scope = scope,
                now = { skewedDeviceInstant },
            )
            val repo = CommunityRepository(
                context = context,
                database = db,
                client = client,
                sync = sync,
                scope = scope,
                now = { skewedDeviceInstant },
            )

            assertTrue(repo.refresh())

            val err = repo.submitReport(
                kind = CommunityReportKind.ROOM_OCCUPIED_DESPITE_FREE,
                room = "203",
                section = null,
                subject = null,
                classDate = null,
                startHour = null,
                payload = ReportPayload(),
                note = null,
                observationType = CommunityObservationType.FUTURE,
                targetStartHour = 14,
            )
            assertNull(err)

            withTimeout(5_000) {
                while (db.communityDao().allOutbox().firstOrNull()?.sentAt == null) {
                    kotlinx.coroutines.delay(25)
                }
            }

            val sentRow = db.communityDao().allOutbox().single()
            assertEquals(
                "Future claim eventDate must use server-anchored IST date (2026-09-15), not +10d skewed device date",
                LocalDate.of(2026, 9, 15),
                sentRow.eventDate,
            )
            assertEquals(
                "Outbox sentAt must use server_now so the 30s undo window does not stay open for 10 days",
                serverAcceptedAt,
                sentRow.sentAt,
            )
            sync.stop()
        } finally {
            scope.cancel()
            server.close()
        }
    }

    @Test
    fun `H4 completed identity replacement deletes old sent reports while preserving and unfreezing unsent queued reports`() = runBlocking {
        val server = TestHttpServer()
        server.handle(
            "/rest/v1/rpc/claim_reporting_identity",
            200,
            """{"ok":true,"state":"completed","replaced":true,"server_now":"2026-09-15T10:00:00Z"}""",
        )
        server.handle("/rest/v1/active_observations", 200, "[]")
        server.handle("/rest/v1/verifications", 200, "[]")
        server.handle(
            "/rest/v1/rpc/my_pending_reports",
            200,
            """{"ok":true,"server_now":"2026-09-15T10:00:00Z","transfer_pending":false,"superseded":false,"claim_pending":false,"claim_replaces_identity":false,"reports":[]}""",
        )
        server.handle(
            "/rest/v1/rpc/submit_report",
            200,
            """{"ok":true,"id":"obs-from-frozen","server_now":"2026-09-15T10:00:02Z"}""",
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val atidFile = File.createTempFile("replace-test-", ".atid")
        try {
            val client = CommunityClient(server.baseUrl, "test-anon-key", context)
            client.client.auth.importSession(
                UserSession(
                    accessToken = "anon-token-2",
                    refreshToken = "anon-refresh-2",
                    expiresIn = 24.hours.inWholeSeconds,
                    tokenType = "bearer",
                    user = UserInfo(id = "anon-2", aud = "authenticated"),
                ),
                autoRefresh = false,
            )

            val t0 = Instant.parse("2026-09-15T09:50:00Z")
            db.communityDao().upsertOutbox(
                CommunityOutboxEntity(
                    idempotencyKey = "old-sent-row",
                    kind = CommunityReportKind.ROOM_OTHER,
                    room = "201",
                    section = null,
                    subject = null,
                    classDate = null,
                    startHour = null,
                    payloadJson = "{}",
                    note = "old identity report",
                    createdAt = t0,
                    sentAt = t0,
                    serverObservationId = "old-obs-id",
                ),
            )
            db.communityDao().upsertOutbox(
                CommunityOutboxEntity(
                    idempotencyKey = "queued-while-frozen",
                    kind = CommunityReportKind.ROOM_OTHER,
                    room = "202",
                    section = null,
                    subject = null,
                    classDate = null,
                    startHour = null,
                    payloadJson = "{}",
                    note = "queued during wait",
                    createdAt = t0,
                    frozenAt = t0,
                ),
            )

            val encoded = AtidCodec.encode("transfer-code-xyz", "correct-horse-battery".toCharArray(), t0)
            atidFile.writeText(encoded)

            val sync = CommunitySync(context, db, client, scope, now = { Instant.parse("2026-09-15T10:00:01Z") })
            val repo = CommunityRepository(context, db, client, sync, scope, now = { Instant.parse("2026-09-15T10:00:01Z") })

            val result = repo.importIdentityBackup(
                uri = Uri.fromFile(atidFile),
                passphrase = "correct-horse-battery".toCharArray(),
                replaceClaimant = true,
            )
            assertTrue(result is CommunityRepository.AtidImportResult.Completed)

            val remainingRows = db.communityDao().allOutbox()
            val remainingKeys = remainingRows.map { it.idempotencyKey }
            assertFalse("Replaced identity's old SENT row must be cleared", "old-sent-row" in remainingKeys)
            val preserved = remainingRows.firstOrNull { it.idempotencyKey == "queued-while-frozen" }
            assertNotNull(
                "Unsent report queued during replacement freeze must be preserved",
                preserved,
            )
            assertNull("Preserved queued report must be unfrozen on completion", preserved!!.frozenAt)
            sync.stop()
        } finally {
            atidFile.delete()
            scope.cancel()
            server.close()
        }
    }

    @Test
    fun `C5 BackupViewModel exposes and exports set-aside quarantine attendance JSON`() = runBlocking {
        val quarantineDir = File(context.cacheDir, "quarantine-test-${System.nanoTime()}")
        val outFile = File.createTempFile("exported-quarantine-", ".json")
        try {
            val quarantine = AttendanceQuarantineStore(quarantineDir)
            val sampleBackupJson = """{"format":"attendo-backup","formatVersion":2,"payload":{}}"""
            quarantine.write(sampleBackupJson)

            val settings = SettingsStore(context)
            val safety = SafetySnapshotStore(File(quarantineDir, "safety"))
            val backupRepo = BackupRepository(
                database = db,
                settings = settings,
                appVersion = AppVersion("1.0.0", 1L),
                safety = safety,
            )
            val vm = com.attendo.ui.settings.BackupViewModel(
                backup = backupRepo,
                documents = DocumentStore(context.contentResolver),
                checkpoint = {},
                attendance = AttendanceRepository(db),
                settings = settings,
                androidBackup = AndroidBackupStore(context),
                appReset = AppReset(context, { db }, settings),
                quarantine = quarantine,
            )

            val loaded = awaitState(vm.state) { it.loaded }
            assertTrue("BackupUiState must surface hasSetAsideAttendance when quarantine exists", loaded.hasSetAsideAttendance)

            vm.exportSetAsideAttendance(Uri.fromFile(outFile))
            awaitState(vm.state) { !it.busy && it.notice != null }
            assertEquals(sampleBackupJson, outFile.readText())
        } finally {
            outFile.delete()
            quarantineDir.deleteRecursively()
        }
    }

    private suspend fun <T> awaitState(
        flow: StateFlow<T>,
        timeoutMs: Long = 5_000L,
        predicate: (T) -> Boolean,
    ): T {
        val subScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        subScope.launch { flow.collect { } }
        val deadline = System.nanoTime() + timeoutMs * 1_000_000L
        try {
            while (true) {
                shadowOf(Looper.getMainLooper()).idle()
                val current = flow.value
                if (predicate(current)) return current
                if (System.nanoTime() >= deadline) {
                    throw AssertionError("Timed out after ${timeoutMs}ms waiting for StateFlow; last value=$current")
                }
                kotlinx.coroutines.delay(15)
            }
        } finally {
            subScope.cancel()
        }
    }

    private fun assertTrueDateMatchesCampus(
        actual: LocalDate?,
        istStart: LocalDate,
        istEnd: LocalDate,
    ) {
        assertEquals(
            "RoomsViewModel.queryDate ($actual) must match campus IST date ($istStart..$istEnd)",
            true,
            actual == istStart || actual == istEnd,
        )
    }

    private class TestHttpServer : AutoCloseable {
        private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
        private val pool = Executors.newCachedThreadPool()
        private val routes = ConcurrentHashMap<String, Pair<Int, String>>()

        val writes = java.util.concurrent.ConcurrentLinkedQueue<String>()
        val baseUrl: String = "http://127.0.0.1:${socket.localPort}"

        init {
            pool.execute {
                while (!socket.isClosed) {
                    val client = try {
                        socket.accept()
                    } catch (_: SocketException) {
                        break
                    }
                    pool.execute {
                        client.use { conn ->
                            val reader = BufferedReader(InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))
                            val requestLine = reader.readLine() ?: return@use
                            val rawTarget = requestLine.split(" ").getOrNull(1).orEmpty()
                            val path = rawTarget.substringBefore('?')
                            if (!requestLine.startsWith("GET ")) writes.add(path)
                            var contentLength = 0
                            while (true) {
                                val header = reader.readLine() ?: break
                                if (header.isEmpty()) break
                                if (header.startsWith("Content-Length:", ignoreCase = true)) {
                                    contentLength = header.substringAfter(':').trim().toIntOrNull() ?: 0
                                }
                            }
                            if (contentLength > 0) {
                                val buf = CharArray(contentLength)
                                var read = 0
                                while (read < contentLength) {
                                    val n = reader.read(buf, read, contentLength - read)
                                    if (n <= 0) break
                                    read += n
                                }
                            }
                            val (status, body) = routes[path] ?: (404 to """{"message":"not found: $path"}""")
                            val bytes = body.toByteArray(StandardCharsets.UTF_8)
                            val statusText = when (status) {
                                200 -> "OK"
                                204 -> "No Content"
                                401 -> "Unauthorized"
                                403 -> "Forbidden"
                                else -> "Not Found"
                            }
                            val headerBlock = buildString {
                                append("HTTP/1.1 $status $statusText\r\n")
                                append("Content-Type: application/json\r\n")
                                append("Content-Length: ${bytes.size}\r\n")
                                append("Connection: close\r\n\r\n")
                            }.toByteArray(StandardCharsets.UTF_8)
                            val out = conn.getOutputStream()
                            out.write(headerBlock)
                            if (status != 204 && bytes.isNotEmpty()) {
                                out.write(bytes)
                            }
                            out.flush()
                        }
                    }
                }
            }
        }

        fun handle(path: String, status: Int, body: String) {
            routes[path] = status to body
        }

        override fun close() {
            runCatching { socket.close() }
            pool.shutdownNow()
        }
    }
}
