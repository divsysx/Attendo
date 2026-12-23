package com.attendo.ui.attendance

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
import com.attendo.data.AttendanceRepository
import com.attendo.data.SemesterRepository
import com.attendo.data.SettingsStore
import com.attendo.data.TimetableMigrator
import com.attendo.data.TimetableRepository
import com.attendo.data.db.AttendoDatabase
import com.attendo.data.db.toEntity
import com.attendo.data.update.ConditionalTextResponse
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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
import java.time.LocalDate
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class CourseDetailViewModelInstructorTest {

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

    private fun writeSignedActiveBundle(): TimetableRepository {
        val payload = """
            {
              "sequence": 2,
              "revision": "2027-even-r1",
              "publishedAt": "2027-01-01T00:00:00Z",
              "termHint": {
                "year": 2027,
                "type": "EVEN",
                "startDate": "2026-12-23",
                "endDate": "2027-04-30"
              },
              "stemExceptions": ["ECA-A", "ECA-B"],
              "recurringSaturdaySections": [],
              "migrations": [],
              "subjects": {
                "OS": "Operating Systems",
                "DBMS": "Database Management Systems"
              },
              "faculty": {
                "AKS": "Dr. A.K. Sharma",
                "RG": "Prof. Ritu Gupta",
                "MK": "Dr. Manish Kumar",
                "PS": "Ms. Priya Singh"
              },
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 1,
                  "room": "204",
                  "subject": "OS",
                  "section": "2nd Yr CSE-A",
                  "faculty": "AKS / RG",
                  "kind": "L",
                  "batch": null
                },
                {
                  "day": "TUE",
                  "startHour": 11,
                  "units": 2,
                  "room": "Lab 1",
                  "subject": "OS",
                  "section": "2nd Yr CSE-A",
                  "faculty": "MK",
                  "kind": "P",
                  "batch": "A1"
                },
                {
                  "day": "TUE",
                  "startHour": 11,
                  "units": 2,
                  "room": "Lab 2",
                  "subject": "OS",
                  "section": "2nd Yr CSE-A",
                  "faculty": "PS",
                  "kind": "P",
                  "batch": "A2"
                },
                {
                  "day": "WED",
                  "startHour": 10,
                  "units": 1,
                  "room": "205",
                  "subject": "DBMS-T",
                  "section": "2nd Yr CSE-A",
                  "faculty": "RG",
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
        return TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
    }

    private suspend fun insertCourse(code: String, name: String): Long {
        val semId = database.semesterDao().current()?.id ?: database.semesterDao().insert(
            Semester(
                year = 2027,
                type = SemesterType.EVEN,
                startDate = LocalDate.of(2026, 12, 23),
                endDate = LocalDate.of(2027, 4, 30),
            ).toEntity(),
        )
        return database.courseDao().insert(
            Course(
                name = name,
                code = code,
                targetPercent = Percent.DEFAULT_TARGET,
                semesterId = semId,
            ).toEntity(),
        )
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

    private suspend fun collectLoadedState(
        vm: CourseDetailViewModel,
        expectInstructors: Boolean = true,
    ): CourseDetailUiState {
        var latest = vm.state.value
        val job = kotlinx.coroutines.CoroutineScope(Dispatchers.IO).launch {
            vm.state.collect { latest = it }
        }
        try {
            drainUntil {
                latest.loaded && (!expectInstructors || latest.instructors.isNotEmpty())
            }
            return latest
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `resolves expanded faculty names for lecture, batch-filtered lab, tutorial, and omits manual courses`() = runBlocking {
        val repo = writeSignedActiveBundle()
        repo.ensureLoaded()
        settings.setSection("2nd Yr CSE-A", "A1")

        val osTheoryId = insertCourse("OS", "Operating Systems")
        val osLabId = insertCourse("OS Lab", "Operating Systems Lab")
        val dbmsTutId = insertCourse("DBMS Tutorial", "Database Management Systems Tutorial")
        val customId = insertCourse("CUSTOM101", "Independent Study")

        val theoryVm = CourseDetailViewModel(attendance, semesters, settings, osTheoryId, timetables = repo)
        val theoryState = collectLoadedState(theoryVm, expectInstructors = true)
        assertEquals(listOf("Dr. A.K. Sharma", "Prof. Ritu Gupta"), theoryState.instructors)
        assertEquals("Dr. A.K. Sharma & Prof. Ritu Gupta", theoryState.instructorsLabel)

        val labVm = CourseDetailViewModel(attendance, semesters, settings, osLabId, timetables = repo)
        val labState = collectLoadedState(labVm, expectInstructors = true)
        assertEquals(listOf("Dr. Manish Kumar"), labState.instructors)
        assertEquals("Dr. Manish Kumar", labState.instructorsLabel)

        val tutVm = CourseDetailViewModel(attendance, semesters, settings, dbmsTutId, timetables = repo)
        val tutState = collectLoadedState(tutVm, expectInstructors = true)
        assertEquals(listOf("Prof. Ritu Gupta"), tutState.instructors)
        assertEquals("Prof. Ritu Gupta", tutState.instructorsLabel)

        val customVm = CourseDetailViewModel(attendance, semesters, settings, customId, timetables = repo)
        val customState = collectLoadedState(customVm, expectInstructors = false)
        assertEquals(emptyList<String>(), customState.instructors)
        assertNull(customState.instructorsLabel)
    }
}
