package com.attendo.ui.attendance

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.json.CanonicalJson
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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
import java.time.LocalDate
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class SeedViewModelTest {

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

    private fun writeSignedBundle(): TimetableRepository {
        val payload = """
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
              "recurringSaturdaySections": [],
              "migrations": [],
              "subjects": {
                "EDC": "Electronic Devices and Circuits",
                "DEPV": "Device Physics",
                "MED": "Medical Electronics",
                "EMT": "Electromagnetic Theory",
                "LIC": "Linear Integrated Circuits",
                "CN": "Computer Networks"
              },
              "faculty": {},
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 2,
                  "room": "201",
                  "subject": "EDC",
                  "section": "2nd Yr ECE-A",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                },
                {
                  "day": "WED",
                  "startHour": 14,
                  "units": 2,
                  "room": "L3",
                  "subject": "EDC",
                  "section": "2nd Yr ECE-A",
                  "faculty": null,
                  "kind": "P",
                  "batch": "A1"
                },
                {
                  "day": "THU",
                  "startHour": 14,
                  "units": 2,
                  "room": "L3",
                  "subject": "EDC",
                  "section": "2nd Yr ECE-A",
                  "faculty": null,
                  "kind": "P",
                  "batch": "A2"
                },
                {
                  "day": "FRI",
                  "startHour": 13,
                  "units": 2,
                  "room": "202",
                  "subject": "DEPV",
                  "section": "2nd Yr ECE-A",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                },
                {
                  "day": "FRI",
                  "startHour": 13,
                  "units": 2,
                  "room": "203",
                  "subject": "MED",
                  "section": "2nd Yr ECE-A",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                },
                {
                  "day": "MON",
                  "startHour": 11,
                  "units": 2,
                  "room": "L1",
                  "subject": "EMT",
                  "section": "2nd Yr ECE-A",
                  "faculty": null,
                  "kind": "P",
                  "batch": "A2"
                },
                {
                  "day": "MON",
                  "startHour": 11,
                  "units": 2,
                  "room": "L2",
                  "subject": "LIC",
                  "section": "2nd Yr ECE-A",
                  "faculty": null,
                  "kind": "P",
                  "batch": "A1"
                },
                {
                  "day": "TUE",
                  "startHour": 10,
                  "units": 2,
                  "room": "301",
                  "subject": "CN",
                  "section": "2nd Yr ECE-B",
                  "faculty": null,
                  "kind": "L",
                  "batch": null
                }
              ]
            }
        """.trimIndent()
        return writeSignedBundle(payload)
    }

    private fun writeSignedBundle(payload: String): TimetableRepository {
        val canonical = CanonicalJson.stringify(Json.parseToJsonElement(payload))
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(keyPair.private)
        sig.update(canonical.toByteArray(Charsets.UTF_8))
        val sigB64 = Base64.getEncoder().encodeToString(sig.sign())
        val raw = """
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
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(raw)
        return TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )
    }

    @Test
    fun `fourth semester Saturday seeding follows the signed SNKT introduction without manual dates`() =
        checkSaturdaySeeding(moved = false)

    @Test
    fun `a manual Saturday does not backdate a later move of an existing course`() =
        checkSaturdaySeeding(moved = true)

    private fun checkSaturdaySeeding(moved: Boolean) = runBlocking {
        val cutover = LocalDate.parse("2026-01-17")
        val start = LocalDate.parse("2026-01-05")
        val end = LocalDate.parse("2026-05-15")
        settings.setTermDates(start, end)
        val manual = if (moved) setOf(cutover.minusWeeks(1)) else emptySet()
        settings.setWorkingSaturdays(manual)
        database.semesterDao().insert(Semester(year = 2026, type = SemesterType.EVEN,
            startDate = start, endDate = end).toEntity())
        val repository = writeSignedBundle("""
            {
              "sequence": 2, "revision": "even-r2", "publishedAt": "2026-01-16T00:00:00Z",
              "termHint": {"year":2026, "type":"EVEN", "startDate":"$start", "endDate":"$end"},
              "stemExceptions": [], "recurringSaturdaySections": [],
              "saturdayEffectiveFrom": ${if (moved) """{"2nd Yr ECE-A":"$cutover"}""" else "{}"},
              "migrations": [{"sequence":2, "effectiveFrom":"$cutover", "renames":{},
                "introduced":${if (moved) "[]" else """["SNKT"]"""}}],
              "subjects": {"SNKT":"Sanskrit"}, "faculty": {},
              "bookings": [{"day":"SAT", "startHour":9, "units":2, "room":"204",
                "subject":"SNKT", "section":"2nd Yr ECE-A", "faculty":null, "kind":"L", "batch":null}]
            }
        """.trimIndent())
        val vm = SeedViewModel(attendance = attendance, timetables = repository, settings = settings,
            semesters = semesters, clock = { cutover.plusWeeks(1) })
        val collector = CoroutineScope(Dispatchers.IO).launch { vm.state.collect {} }
        try {
            drainUntil { vm.state.value.loaded }
            vm.setSection("2nd Yr ECE-A")
            drainUntil { "SNKT" in vm.state.value.selected }
            vm.apply()
            drainUntil { vm.state.value.created != null }
            assertEquals(cutover, attendance.patterns.first().single().effectiveFrom)
            assertEquals(listOf(cutover, cutover.plusWeeks(1)), attendance.sessions.first().map { it.date }.sorted())
            assertEquals(manual, settings.current.calendar.workingSaturdays)
            val calendar = settings.current.effectiveCalendar(repository.ensureLoaded())
            assertEquals(moved, attendance.dayPlan(cutover.minusWeeks(1), calendar).isTeachingDay)
            assertTrue(attendance.dayPlan(cutover, calendar).isTeachingDay)
            assertEquals(0, attendance.syncSessions(calendar, cutover.plusWeeks(1)))
        } finally {
            collector.cancel()
        }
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

    @Test
    fun `unchecking MED removes clash and survives batch switches but resets on section change`() = runBlocking {
        val timetables = writeSignedBundle()
        val vm = SeedViewModel(
            attendance = attendance,
            timetables = timetables,
            settings = settings,
            semesters = semesters,
            clock = { LocalDate.of(2026, 8, 10) },
        )
        val collector = CoroutineScope(Dispatchers.IO).launch { vm.state.collect {} }
        try {
            drainUntil { vm.state.value.loaded }
            vm.setSection("2nd Yr ECE-A")
            drainUntil { vm.state.value.section == "2nd Yr ECE-A" && vm.state.value.proposals.isNotEmpty() }

            assertEquals(
                listOf("Mon 11 AM–1 PM: EMT Lab (A2) vs LIC Lab (A1)", "Fri 1–3 PM: DEPV vs MED"),
                vm.state.value.clashes.map { it.label },
            )

            vm.toggle("MED")
            drainUntil { "MED" !in vm.state.value.selected }
            assertFalse("MED" in vm.state.value.selected)
            assertEquals(
                listOf("Mon 11 AM–1 PM: EMT Lab (A2) vs LIC Lab (A1)"),
                vm.state.value.clashes.map { it.label },
            )

            vm.setBatch("A1")
            drainUntil { vm.state.value.batch == "A1" }
            assertFalse("MED" in vm.state.value.selected)
            assertTrue("LIC Lab" in vm.state.value.selected)
            assertTrue(vm.state.value.clashes.isEmpty())

            vm.setBatch("A2")
            drainUntil { vm.state.value.batch == "A2" }
            assertFalse("MED" in vm.state.value.selected)
            assertTrue("EMT Lab" in vm.state.value.selected)
            assertTrue(vm.state.value.clashes.isEmpty())

            vm.setBatch(null)
            drainUntil { vm.state.value.batch == null }
            assertFalse("MED" in vm.state.value.selected)
            assertTrue("EMT Lab" in vm.state.value.selected)
            assertTrue("LIC Lab" in vm.state.value.selected)
            assertEquals(
                listOf("Mon 11 AM–1 PM: EMT Lab (A2) vs LIC Lab (A1)"),
                vm.state.value.clashes.map { it.label },
            )

            // Switching sections resets batch and manual exclusions.
            vm.setSection("2nd Yr ECE-B")
            drainUntil { vm.state.value.section == "2nd Yr ECE-B" }
            assertEquals(null, vm.state.value.batch)
            assertEquals(setOf("CN"), vm.state.value.selected)

            vm.setSection("2nd Yr ECE-A")
            drainUntil { vm.state.value.section == "2nd Yr ECE-A" }
            assertTrue("MED" in vm.state.value.selected)
        } finally {
            collector.cancel()
        }
    }

    @Test
    fun `apply creates only chosen courses in active semester and ignores double tap`() = runBlocking {
        settings.setTermDates(LocalDate.of(2026, 7, 28), LocalDate.of(2026, 11, 20))
        val semesterId = database.semesterDao().insert(
            Semester(
                year = 2026,
                type = SemesterType.ODD,
                startDate = LocalDate.of(2026, 7, 28),
                endDate = LocalDate.of(2026, 11, 20),
            ).toEntity(),
        )

        val timetables = writeSignedBundle()
        val vm = SeedViewModel(
            attendance = attendance,
            timetables = timetables,
            settings = settings,
            semesters = semesters,
            clock = { LocalDate.of(2026, 8, 10) },
        )
        val collector = CoroutineScope(Dispatchers.IO).launch { vm.state.collect {} }
        try {
            drainUntil { vm.state.value.loaded }
            vm.setSection("2nd Yr ECE-A")
            vm.setBatch("A1")
            drainUntil { vm.state.value.batch == "A1" && vm.state.value.proposals.isNotEmpty() }
            vm.toggle("MED")
            drainUntil { "MED" !in vm.state.value.selected }

            // Immediate double tap must not create duplicate courses.
            vm.apply()
            vm.apply()
            drainUntil { vm.state.value.created != null }

            val createdCourses = attendance.courses.first()
            assertEquals(listOf("DEPV", "EDC", "EDC Lab", "LIC Lab"), createdCourses.map { it.code }.sorted())
            assertTrue(createdCourses.all { it.semesterId == semesterId })
            assertEquals(4, vm.state.value.created)
            assertTrue(attendance.sessions.first().isNotEmpty())
        } finally {
            collector.cancel()
        }
    }

    @Test
    fun `apply does nothing when nothing is selected`() = runBlocking {
        val timetables = writeSignedBundle()
        val vm = SeedViewModel(
            attendance = attendance,
            timetables = timetables,
            settings = settings,
            semesters = semesters,
            clock = { LocalDate.of(2026, 8, 10) },
        )
        val collector = CoroutineScope(Dispatchers.IO).launch { vm.state.collect {} }
        try {
            drainUntil { vm.state.value.loaded }
            vm.setSection("2nd Yr ECE-A")
            drainUntil { vm.state.value.section == "2nd Yr ECE-A" && vm.state.value.proposals.isNotEmpty() }
            vm.selectNone()
            drainUntil { !vm.state.value.canApply }

            assertFalse(vm.state.value.canApply)
            assertTrue(vm.state.value.clashes.isEmpty())

            vm.apply()
            drainUntil(timeoutMs = 200L) { false }

            assertTrue(attendance.courses.first().isEmpty())
            assertEquals(null, vm.state.value.created)
        } finally {
            collector.cancel()
        }
    }
}
