package com.attendo.data

import android.app.Application
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.engine.SessionOps
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.CancellationReason
import com.attendo.core.model.Course
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionPattern
import com.attendo.core.model.SessionStatus
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.toEntity
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.DayOfWeek
import java.time.LocalDate

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class AttendanceSemesterScopeTest {
    private lateinit var db: AttendoDatabase
    private lateinit var repo: AttendanceRepository
    private val monday = LocalDate.of(2026, 8, 3)
    private val end = monday.plusWeeks(2)
    private val calendar = AcademicCalendar(monday.minusWeeks(1), end.plusWeeks(1))

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(), AttendoDatabase::class.java)
            .allowMainThreadQueries().build()
        repo = AttendanceRepository(db)
    }

    @After
    fun tearDown() = db.close()

    private suspend fun currentTerm() = db.semesterDao().insert(
        Semester(year = 2026, type = SemesterType.ODD, startDate = monday, endDate = end).toEntity(),
    )

    private suspend fun course(code: String, term: Long?, archived: Boolean = false): Long {
        val id = repo.addCourse(Course(name = code, code = code, semesterId = term, archived = archived))
        repo.addPattern(
            SessionPattern(courseId = id, dayOfWeek = DayOfWeek.MONDAY, startHour = 9,
                units = 1, effectiveFrom = calendar.termStart),
        )
        return id
    }

    private suspend fun mixedTerms(): Set<Long> {
        val previous = db.semesterDao().insert(
            Semester(year = 2026, type = SemesterType.EVEN, startDate = monday.minusMonths(6),
                endDate = monday.minusMonths(2)).toEntity(),
        )
        val current = currentTerm()
        course("OLD", previous) // older but still unarchived after a partial sync
        course("ARCHIVED", current, archived = true)
        course("DANGLING", 9999L)
        return setOf(course("ACTIVE", current), course("LEGACY", null))
    }

    private suspend fun stored(courseId: Long, date: LocalDate): Long =
        db.sessionDao().insert(SessionOps.adhoc(courseId, date, 12, 1).toEntity())

    @Test
    fun `generation and day plans use the current semester including both endpoints`() = runBlocking {
        val ids = mixedTerms()
        assertEquals(ids, repo.dayPlan(monday, calendar).missing.map { it.courseId }.toSet())
        assertFalse(repo.dayPlan(calendar.termStart, calendar).hasAnything)
        assertFalse(repo.dayPlan(calendar.termEnd, calendar).hasAnything)
        assertEquals(6, repo.syncSessions(calendar, calendar.termEnd))
        assertEquals(0, repo.syncSessions(calendar, calendar.termEnd))
        assertEquals(ids, db.sessionDao().all().map { it.courseId }.toSet())
        assertEquals(setOf(monday, monday.plusWeeks(1), end), db.sessionDao().all().map { it.date }.toSet())
        assertEquals(ids, repo.activeCourses.first().map { it.id }.toSet())
    }

    @Test
    fun `day bulk and holiday actions never change a previous or archived course`() = runBlocking {
        val ids = mixedTerms()
        for (course in db.courseDao().all()) stored(course.id, monday)
        val stale = db.sessionDao().all().filter { it.courseId !in ids }
        assertEquals(ids, repo.dayPlan(monday, calendar).stored.map { it.courseId }.toSet())
        assertEquals(ids, repo.sessionsOn(monday).first().map { it.courseId }.toSet())
        assertEquals(2, repo.cancelDayAsHoliday(monday))
        assertEquals(2, repo.restoreHoliday(monday))
        assertEquals(4, repo.approveDay(monday, calendar))
        assertEquals(0, repo.markDayAbsent(monday, calendar))
        assertEquals(stale, db.sessionDao().all().filter { it.courseId !in ids })
        assertTrue(db.sessionDao().all().filter { it.courseId in ids }.all { it.status == SessionStatus.HELD })
    }

    @Test
    fun `backlog scopes stored rows and missing drafts before applying the time cutoff`() = runBlocking {
        val ids = mixedTerms()
        for (course in db.courseDao().all()) stored(course.id, monday)
        val before = stored(ids.first(), calendar.termStart)
        val after = stored(ids.first(), calendar.termEnd)
        val stale = db.sessionDao().all().filter { it.courseId !in ids || it.id == before || it.id == after }
        val now = monday.atTime(10, 0)
        val (pending, missing) = repo.backlogBetween(calendar.termStart, calendar.termEnd, calendar, now)
        assertTrue(pending.isEmpty()) // the 12:00 extras have not ended
        assertEquals(ids, missing.map { it.courseId }.toSet())
        assertEquals(2, repo.markBacklogAbsent(calendar.termStart, calendar.termEnd, calendar, now))
        assertEquals(2, repo.cancelBacklog(calendar.termStart, monday, CancellationReason.HOLIDAY,
            calendar, monday.atTime(13, 0)))
        assertEquals(4, repo.markBacklogAbsent(monday, calendar.termEnd, calendar, calendar.termEnd.atTime(18, 0)))
        assertEquals(stale, db.sessionDao().all().filter { it.courseId !in ids || it.id == before || it.id == after })
    }

    @Test
    fun `a stale tap cannot materialise or mark a slot after its semester is archived`() = runBlocking {
        val term = currentTerm()
        val id = course("ACTIVE", term)
        val draft = repo.dayPlan(monday, calendar).missing.single()
        val row = repo.sessionById(stored(id, monday))!!
        db.semesterDao().setArchived(term, true)
        assertEquals(-1L, repo.materialise(draft))
        repo.approve(row)
        assertEquals(SessionStatus.SCHEDULED, repo.sessionById(row.id)!!.status)
        assertEquals(0, repo.approveDay(monday, calendar))
        assertEquals(1, db.sessionDao().all().size)
    }

    @Test
    fun `legacy courses work before the first semester but cannot leak from an archived-only database`() = runBlocking {
        course("LEGACY", null)
        assertEquals(1, repo.syncSessions(calendar.copy(termStart = monday), monday))
        db.semesterDao().setArchived(currentTerm(), true)
        assertFalse(repo.dayPlan(monday, calendar).hasAnything)
        assertEquals(0, repo.syncSessions(calendar, end))
    }
}
