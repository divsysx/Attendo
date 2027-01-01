package com.attendo.data

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.json.CanonicalJson
import com.attendo.data.update.ConditionalTextResponse
import com.attendo.data.update.HttpClient
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
import java.util.Base64

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class)
class TimetableRepositoryTest {

    private lateinit var context: Context
    private lateinit var keyPair: KeyPair
    private lateinit var publicKeySpki: String

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        File(context.filesDir, TimetableRepository.DIRECTORY_NAME).deleteRecursively()
        context.getSharedPreferences(TimetableMigrator.FILE_NAME, Context.MODE_PRIVATE)
            .edit().clear().commit()

        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"))
        keyPair = gen.generateKeyPair()
        publicKeySpki = Base64.getEncoder().encodeToString(keyPair.public.encoded)
    }

    private fun signedBundle(
        sequence: Int,
        revision: String,
        room: String = "204",
        signer: KeyPair = keyPair,
        day: String = "MON",
        saturdayFrom: String? = null,
    ): String {
        val payload = """
            {
              "sequence": $sequence,
              "revision": "$revision",
              "publishedAt": "2027-04-01T00:00:00Z",
              "termHint": {
                "year": 2027,
                "type": "EVEN",
                "startDate": "2027-01-01",
                "endDate": "2027-04-30"
              },
              "stemExceptions": ["ECA-A", "ECA-B"],
              ${if (saturdayFrom != null) """"saturdayEffectiveFrom":{"2nd Yr CSE-A":"$saturdayFrom"},""" else ""}
              "recurringSaturdaySections": ["1st Yr CSE-A"],
              "migrations": [
                {
                  "sequence": $sequence,
                  "effectiveFrom": "2027-04-05",
                  "renames": {},
                  "introduced": []
                }
              ],
              "subjects": { "ADEC": "Analog and Digital Electronic Circuits" },
              "faculty": { "RHS": "Dr. R.H. Sharma" },
              "bookings": [
                {
                  "day": "$day",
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
        sig.initSign(signer.private)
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
    fun `HttpClient rejects non-HTTPS urls`() = runBlocking {
        val response = HttpClient().getConditionalText("http://example.com/latest.json", etag = null)
        assertTrue(response is ConditionalTextResponse.Failed)
    }

    @Test
    fun `falls back to bundled assets when no cached bundle exists`() = runBlocking {
        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )

        val tt = repo.timetable()
        assertEquals(2, tt.sequence)
        assertEquals(2027, tt.termHint?.year)
        assertTrue(tt.migrations.isEmpty())
        assertEquals(TimetableSource.BUNDLED, tt.source)
        assertTrue(tt.bookings.isNotEmpty())
    }

    @Test
    fun `loads valid active json over bundled asset when sequence is greater or equal`() = runBlocking {
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(signedBundle(sequence = 2, revision = "2027-even-r2", room = "315"))

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )

        val tt = repo.timetable()
        assertEquals(2, tt.sequence)
        assertEquals("2027-even-r2", tt.revision)
        assertEquals(TimetableSource.OTA_CACHE, tt.source)
        assertEquals("315", tt.bookings.single().room)
    }

    @Test
    fun `fails closed and falls back to bundled when active json has bad signature`() = runBlocking {
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        val tampered = signedBundle(sequence = 2, revision = "2027-even-r2").replace("204", "999")
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(tampered)

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.NotModified },
        )

        val tt = repo.timetable()
        assertEquals(2, tt.sequence)
        assertEquals(2027, tt.termHint?.year)
        assertTrue(tt.migrations.isEmpty())
        assertEquals(TimetableSource.BUNDLED, tt.source)
    }

    @Test
    fun `signed Saturday date overrides inferred transition and survives reload`() = runBlocking {
        val update = signedBundle(3, "moved", day = "SAT", saturdayFrom = "2027-04-15")
        fun open() = TimetableRepository(context, publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.Modified(update, null) })
        val repo = open()
        assertTrue(repo.refreshIfDue(force = true) is TimetableRefreshResult.Updated)
        for (edition in listOf(repo.timetable(), open().timetable())) {
            val calendar = AppSettings(section = "2nd Yr CSE-A").effectiveCalendar(edition)
            assertFalse(calendar.isTeachingDay(java.time.LocalDate.parse("2027-04-10")))
            assertTrue(calendar.isTeachingDay(java.time.LocalDate.parse("2027-04-17")))
        }
    }

    @Test
    fun `a weekday course moved to Saturday starts on the OTA date even after a restart`() = runBlocking {
        val update = signedBundle(sequence = 3, revision = "moved", day = "SAT")
        fun open() = TimetableRepository(context, publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> ConditionalTextResponse.Modified(update, null) })
        val repo = open()
        assertTrue(repo.refreshIfDue(force = true) is TimetableRefreshResult.Updated)
        for (edition in listOf(repo.timetable(), open().timetable())) {
            val calendar = AppSettings(section = "2nd Yr CSE-A").effectiveCalendar(edition)
            assertFalse(calendar.isTeachingDay(java.time.LocalDate.parse("2027-04-03")))
            assertTrue(calendar.isTeachingDay(java.time.LocalDate.parse("2027-04-10")))
        }
    }

    @Test
    fun `refresh updates StateFlow once and force bypasses the brief duplicate guard`() = runBlocking {
        var nowMs = 1_000_000L
        var callbackCount = 0
        var nextResponse: ConditionalTextResponse = ConditionalTextResponse.Modified(
            body = signedBundle(sequence = 3, revision = "2027-even-r2", room = "401"),
            etag = "\"etag-2\"",
        )

        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> nextResponse },
            clockMs = { nowMs },
            onTimetableUpdated = { callbackCount++ },
        )

        // Initial load is bundled seq 2.
        assertEquals(2, repo.timetable().sequence)

        // First refresh fetches seq 3 and updates StateFlow reactively.
        val r1 = repo.refreshIfDue(force = false)
        assertTrue("expected Updated, got $r1", r1 is TimetableRefreshResult.Updated)
        assertEquals(3, repo.timetable.value.sequence)
        assertEquals("401", repo.timetable.value.bookings.single().room)
        assertEquals(1, callbackCount)

        nowMs += 1_000L
        val r2 = repo.refreshIfDue(force = false)
        assertTrue(r2 is TimetableRefreshResult.Skipped)

        // Forced refresh with equal sequence returns UpToDate and keeps seq 3.
        nextResponse = ConditionalTextResponse.Modified(
            body = signedBundle(sequence = 3, revision = "2027-even-r2-dup", room = "999"),
            etag = "\"etag-2-dup\"",
        )
        val r3 = repo.refreshIfDue(force = true)
        assertTrue(r3 is TimetableRefreshResult.UpToDate)
        assertEquals("401", repo.timetable.value.bookings.single().room)
        assertEquals(1, callbackCount)
    }

    @Test
    fun `a new launch immediately revalidates the verified cache even after a 304`() = runBlocking {
        var now = 0L
        val tags = mutableListOf<String?>()
        val signed = signedBundle(sequence = 3, revision = "2027-even-r2", room = "401")
        fun launch() = TimetableRepository(
            context = context, publicKeySpki = publicKeySpki, clockMs = { now },
            fetchRemote = { _, tag ->
                tags += tag
                if (tag == null) ConditionalTextResponse.Modified(signed, "etag-3")
                else ConditionalTextResponse.NotModified
            },
        )

        val first = launch()
        assertTrue(first.refreshIfDue() is TimetableRefreshResult.Updated)
        assertEquals(TimetableRefreshResult.Skipped, first.refreshIfDue())
        now += 5_000
        assertEquals(TimetableRefreshResult.UpToDate, first.refreshIfDue())
        val reopened = launch()
        assertEquals(TimetableRefreshResult.UpToDate, reopened.refreshIfDue())
        assertEquals("401", reopened.timetable().bookings.single().room)
        assertEquals(listOf(null, "etag-3", "etag-3"), tags)
    }

    @Test
    fun `a verified response matching the packaged sequence supplies an ETag on the next launch`() = runBlocking {
        val tags = mutableListOf<String?>()
        val signed = signedBundle(sequence = 2, revision = "2027-even-r1")
        fun launch() = TimetableRepository(
            context = context, publicKeySpki = publicKeySpki, clockMs = { 500L },
            fetchRemote = { _, tag ->
                tags += tag
                if (tag == null) ConditionalTextResponse.Modified(signed, "etag-2")
                else ConditionalTextResponse.NotModified
            },
        )
        assertEquals(TimetableRefreshResult.UpToDate, launch().refreshIfDue())
        val next = launch()
        assertEquals(TimetableRefreshResult.UpToDate, next.refreshIfDue())
        assertEquals(listOf(null, "etag-2"), tags)
        assertEquals(TimetableSource.BUNDLED, next.timetable().source)
    }

    @Test
    fun `offline launches retain verified bookings and suppress rapid retries until clear all`() = runBlocking {
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(signedBundle(3, "2027-even-r2", "401"))
        var attempts = 0
        val repo = TimetableRepository(
            context = context, publicKeySpki = publicKeySpki, clockMs = { 10L },
            fetchRemote = { _, _ -> attempts++; ConditionalTextResponse.Failed },
        )
        assertEquals(TimetableRefreshResult.Failed, repo.refreshIfDue())
        assertEquals(TimetableRefreshResult.Skipped, repo.refreshIfDue())
        assertEquals("401", repo.timetable().bookings.single().room)
        repo.resetForClearAll()
        assertEquals(TimetableRefreshResult.Failed, repo.refreshIfDue())
        assertEquals(2, attempts)
        assertEquals(TimetableSource.BUNDLED, repo.timetable().source)
    }

    @Test
    fun `downgrade seq 3 to seq 2 returns UpToDate while bad signature returns Failed`() = runBlocking {
        val dir = File(context.filesDir, TimetableRepository.DIRECTORY_NAME).apply { mkdirs() }
        File(dir, TimetableRepository.ACTIVE_FILE_NAME).writeText(
            signedBundle(sequence = 3, revision = "2027-even-r2", room = "318"),
        )

        var nextResponse: ConditionalTextResponse = ConditionalTextResponse.Modified(
            body = signedBundle(sequence = 2, revision = "2027-even-r1", room = "204"),
            etag = "\"etag-2\"",
        )
        var callbackCount = 0
        val repo = TimetableRepository(
            context = context,
            publicKeySpki = publicKeySpki,
            fetchRemote = { _, _ -> nextResponse },
            onTimetableUpdated = { callbackCount++ },
        )

        assertEquals(3, repo.timetable().sequence)

        // Validly signed older bundle (seq 3 -> seq 2) is UpToDate, not Failed, and never downgrades.
        val downgrade = repo.refreshIfDue(force = true)
        assertEquals(TimetableRefreshResult.UpToDate, downgrade)
        assertEquals(3, repo.timetable.value.sequence)
        assertEquals("318", repo.timetable.value.bookings.single().room)
        assertEquals(0, callbackCount)

        // Genuine bad signature still fails closed as Failed.
        nextResponse = ConditionalTextResponse.Modified(
            body = signedBundle(sequence = 4, revision = "2027-even-r3", room = "505").replace("505", "999"),
            etag = "\"etag-bad\"",
        )
        val tampered = repo.refreshIfDue(force = true)
        assertEquals(TimetableRefreshResult.Failed, tampered)
        assertEquals(3, repo.timetable.value.sequence)
        assertEquals("318", repo.timetable.value.bookings.single().room)
    }
}
