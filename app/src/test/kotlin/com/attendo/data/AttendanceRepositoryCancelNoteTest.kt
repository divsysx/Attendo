package com.attendo.data

import android.app.Application
import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.Course
import com.attendo.core.model.SessionStatus
import com.attendo.data.db.AttendoDatabase
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant
import java.time.LocalDate

/**
 * Verifies sticky `CancellationReason.OTHER` note cleanup through the real Room
 * database and [AttendanceRepository], including sync outbox columns (`dirty` and
 * `clientUpdatedAt`).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class AttendanceRepositoryCancelNoteTest {

    private lateinit var db: AttendoDatabase
    private lateinit var repo: AttendanceRepository
    private var currentTime: Instant = Instant.parse("2026-11-17T06:00:00Z")

    private val date: LocalDate = LocalDate.of(2026, 11, 17)

    @Before
    fun setUp() {
        val context: Context = ApplicationProvider.getApplicationContext()
        db = Room.inMemoryDatabaseBuilder(context, AttendoDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        repo = AttendanceRepository(db) { currentTime }
    }

    @After
    fun tearDown() = db.close()

    private suspend fun insertSession(note: String? = null): Long {
        val courseId = repo.addCourse(Course(name = "Networks", code = "CN"))
        return repo.addAdhoc(
            courseId = courseId,
            date = date,
            startHour = 10,
            unitsPlanned = 2,
            note = note,
        )
    }

    private suspend fun markClean(sessionId: Long, stamp: Long) {
        val entity = db.sessionDao().byId(sessionId)!!
        db.sessionDao().update(entity.copy(dirty = false, clientUpdatedAt = stamp))
    }

    @Test
    fun `cancel OTHER with note then reopen clears note and marks row dirty with bumped timestamp`() = runBlocking {
        val id = insertSession()
        val initial = repo.sessionById(id)!!

        repo.cancel(initial, CancellationReason.OTHER, "Prof on leave")
        val cancelled = repo.sessionById(id)!!
        assertEquals("Prof on leave", cancelled.note)

        val beforeStamp = currentTime.toEpochMilli()
        markClean(id, beforeStamp)

        currentTime = currentTime.plusSeconds(120)
        repo.reopen(cancelled)

        val reopenedEntity = db.sessionDao().byId(id)!!
        assertEquals(SessionStatus.SCHEDULED, reopenedEntity.status)
        assertNull(reopenedEntity.cancellationReason)
        assertNull(reopenedEntity.note)
        assertTrue("Reopen clearing note must mark row dirty for sync", reopenedEntity.dirty)
        assertEquals(currentTime.toEpochMilli(), reopenedEntity.clientUpdatedAt)
        assertTrue(reopenedEntity.clientUpdatedAt!! > beforeStamp)
    }

    @Test
    fun `cancel OTHER with note then re-cancel as FACULTY_CANCELLED or HOLIDAY clears note and marks dirty`() = runBlocking {
        val id1 = insertSession()
        repo.cancel(repo.sessionById(id1)!!, CancellationReason.OTHER, "Prof on leave")
        markClean(id1, currentTime.toEpochMilli())

        currentTime = currentTime.plusSeconds(60)
        repo.cancel(repo.sessionById(id1)!!, CancellationReason.FACULTY_CANCELLED)
        val facultyEntity = db.sessionDao().byId(id1)!!
        assertEquals(CancellationReason.FACULTY_CANCELLED, facultyEntity.cancellationReason)
        assertNull(facultyEntity.note)
        assertTrue(facultyEntity.dirty)
        assertEquals(currentTime.toEpochMilli(), facultyEntity.clientUpdatedAt)

        val id2 = insertSession()
        repo.cancel(repo.sessionById(id2)!!, CancellationReason.OTHER, "Prof on leave")
        markClean(id2, currentTime.toEpochMilli())

        currentTime = currentTime.plusSeconds(60)
        repo.cancel(repo.sessionById(id2)!!, CancellationReason.HOLIDAY)
        val holidayEntity = db.sessionDao().byId(id2)!!
        assertEquals(CancellationReason.HOLIDAY, holidayEntity.cancellationReason)
        assertNull(holidayEntity.note)
        assertTrue(holidayEntity.dirty)
        assertEquals(currentTime.toEpochMilli(), holidayEntity.clientUpdatedAt)
    }

    @Test
    fun `cancel OTHER with note then markPresent or markAbsent clears note and marks dirty`() = runBlocking {
        val id1 = insertSession()
        repo.cancel(repo.sessionById(id1)!!, CancellationReason.OTHER, "Prof on leave")
        markClean(id1, currentTime.toEpochMilli())

        currentTime = currentTime.plusSeconds(60)
        repo.markPresent(repo.sessionById(id1)!!)
        val presentEntity = db.sessionDao().byId(id1)!!
        assertEquals(SessionStatus.HELD, presentEntity.status)
        assertNull(presentEntity.note)
        assertTrue(presentEntity.dirty)
        assertEquals(currentTime.toEpochMilli(), presentEntity.clientUpdatedAt)

        val id2 = insertSession()
        repo.cancel(repo.sessionById(id2)!!, CancellationReason.OTHER, "Prof on leave")
        markClean(id2, currentTime.toEpochMilli())

        currentTime = currentTime.plusSeconds(60)
        repo.markAbsent(repo.sessionById(id2)!!)
        val absentEntity = db.sessionDao().byId(id2)!!
        assertEquals(SessionStatus.HELD, absentEntity.status)
        assertNull(absentEntity.note)
        assertTrue(absentEntity.dirty)
        assertEquals(currentTime.toEpochMilli(), absentEntity.clientUpdatedAt)
    }

    @Test
    fun `reopening a non-OTHER session with personal note preserves the personal note`() = runBlocking {
        val id = insertSession(note = "Bring lab manual")
        repo.markPresent(repo.sessionById(id)!!)

        currentTime = currentTime.plusSeconds(60)
        repo.reopen(repo.sessionById(id)!!)

        val reopened = repo.sessionById(id)!!
        assertEquals(SessionStatus.SCHEDULED, reopened.status)
        assertEquals("Bring lab manual", reopened.note)
    }
}
