package com.attendo.core.data

import com.attendo.core.json.CanonicalJson
import com.attendo.core.model.RecurringSaturdays
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.time.DayOfWeek
import java.time.LocalDate
import java.util.Base64

class TimetableBundleTest {

    private fun generateKeyPair(): KeyPair {
        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"))
        return gen.generateKeyPair()
    }

    private fun spkiBase64(keyPair: KeyPair): String =
        Base64.getEncoder().encodeToString(keyPair.public.encoded)

    private fun signDer(payloadJson: String, keyPair: KeyPair): String {
        val canonical = CanonicalJson.stringify(Json.parseToJsonElement(payloadJson))
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(keyPair.private)
        sig.update(canonical.toByteArray(Charsets.UTF_8))
        return Base64.getEncoder().encodeToString(sig.sign())
    }

    private fun derToP1363(der: ByteArray): ByteArray {
        var offset = 2
        if (der[1].toInt() and 0x80 != 0) offset += (der[1].toInt() and 0x7f)
        require(der[offset] == 0x02.toByte())
        val rLen = der[offset + 1].toInt() and 0xff
        val rBytes = der.copyOfRange(offset + 2, offset + 2 + rLen)
        offset += 2 + rLen
        require(der[offset] == 0x02.toByte())
        val sLen = der[offset + 1].toInt() and 0xff
        val sBytes = der.copyOfRange(offset + 2, offset + 2 + sLen)

        fun pad32(bytes: ByteArray): ByteArray {
            val trimmed = if (bytes.size > 32 && bytes[0] == 0.toByte()) {
                bytes.copyOfRange(bytes.size - 32, bytes.size)
            } else {
                bytes
            }
            val out = ByteArray(32)
            trimmed.copyInto(out, destinationOffset = 32 - trimmed.size)
            return out
        }

        return pad32(rBytes) + pad32(sBytes)
    }

    private fun samplePayload(
        sequence: Int = 1,
        revision: String = "2026-odd-r1",
        bookingsJson: String = """
            [
              {
                "day": "MON",
                "startHour": 9,
                "units": 2,
                "room": "204",
                "subject": "ADEC",
                "section": "2nd Yr CSE-A",
                "faculty": "RHS",
                "kind": "L",
                "batch": null
              }
            ]
        """.trimIndent(),
        termHintJson: String = """
            {
              "year": 2026,
              "type": "ODD",
              "startDate": "2026-07-28",
              "endDate": "2026-11-20"
            }
        """.trimIndent(),
        migrationsJson: String = """
            [
              {
                "sequence": 1,
                "effectiveFrom": "2026-09-17",
                "renames": { "SFL": "FIT INDIA" },
                "introduced": ["MLDL", "DE"]
              }
            ]
        """.trimIndent(),
    ): String = """
        {
          "sequence": $sequence,
          "revision": "$revision",
          "publishedAt": "2026-09-17T00:00:00Z",
          "termHint": $termHintJson,
          "stemExceptions": ["ECA-A", "ECA-B"],
          "recurringSaturdaySections": ["1st Yr CSE-A", "4th Yr EE"],
          "migrations": $migrationsJson,
          "subjects": { "ADEC": "Analog and Digital Electronic Circuits" },
          "faculty": { "RHS": "Dr. R.H. Sharma" },
          "bookings": $bookingsJson
        }
    """.trimIndent()

    private fun wrapEnvelope(
        payloadJson: String,
        signatureBase64: String,
        format: String = TimetableBundleCodec.FORMAT,
        schemaVersion: Int = TimetableBundleCodec.SCHEMA_VERSION,
        algorithm: String = TimetableBundleCodec.SIGNATURE_ALGORITHM,
    ): String = """
        {
          "format": "$format",
          "schemaVersion": $schemaVersion,
          "signature": {
            "algorithm": "$algorithm",
            "value": "$signatureBase64"
          },
          "payload": $payloadJson
        }
    """.trimIndent()

    @Test
    fun `decodes and verifies valid DER-signed bundle`() {
        val kp = generateKeyPair()
        val payload = samplePayload(sequence = 2, revision = "2026-odd-r2")
        val envelope = wrapEnvelope(payload, signDer(payload, kp))

        val result = TimetableBundleCodec.decodeAndVerify(envelope, spkiBase64(kp), minSequence = 1)

        assertTrue("expected valid bundle, got $result", result is TimetableBundleResult.Valid)
        val bundle = (result as TimetableBundleResult.Valid).bundle
        assertEquals(2, bundle.sequence)
        assertEquals("2026-odd-r2", bundle.revision)
        assertEquals(2026, bundle.termHint?.year)
        assertEquals(SemesterType.ODD, bundle.termHint?.type)
        assertEquals(LocalDate.of(2026, 7, 28), bundle.termHint?.startDate)
        assertEquals(LocalDate.of(2026, 11, 20), bundle.termHint?.endDate)
        assertEquals(setOf("ECA-A", "ECA-B"), bundle.stemExceptions)
        assertEquals(setOf("1st Yr CSE-A", "4th Yr EE"), bundle.recurringSaturdaySections)
        assertEquals(1, bundle.migrations.size)
        assertEquals(mapOf("SFL" to "FIT INDIA"), bundle.migrations.single().renames)
        assertEquals(1, bundle.bookings.size)
        assertEquals(
            RoomBooking(
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 2,
                room = "204",
                subject = "ADEC",
                section = "2nd Yr CSE-A",
                faculty = "RHS",
                kind = SessionKind.LECTURE,
                batch = null,
            ),
            bundle.bookings.single(),
        )
    }

    @Test
    fun `accepts 64-byte raw IEEE P1363 signature for WebCrypto parity`() {
        val kp = generateKeyPair()
        val payload = samplePayload(sequence = 1)
        val der = Base64.getDecoder().decode(signDer(payload, kp))
        val rawP1363 = Base64.getEncoder().encodeToString(derToP1363(der))
        val envelope = wrapEnvelope(payload, rawP1363)

        val result = TimetableBundleCodec.decodeAndVerify(envelope, spkiBase64(kp))

        assertTrue("expected valid P1363 bundle, got $result", result is TimetableBundleResult.Valid)
    }

    @Test
    fun `rejects tampered payload`() {
        val kp = generateKeyPair()
        val payload = samplePayload(sequence = 2, revision = "2026-odd-r2")
        val sig = signDer(payload, kp)
        val tampered = payload.replace("204", "999")
        val envelope = wrapEnvelope(tampered, sig)

        val result = TimetableBundleCodec.decodeAndVerify(envelope, spkiBase64(kp))

        assertTrue(result is TimetableBundleResult.Invalid)
    }

    @Test
    fun `rejects bundle signed with wrong key`() {
        val signer = generateKeyPair()
        val verifier = generateKeyPair()
        val payload = samplePayload(sequence = 1)
        val envelope = wrapEnvelope(payload, signDer(payload, signer))

        val result = TimetableBundleCodec.decodeAndVerify(envelope, spkiBase64(verifier))

        assertTrue(result is TimetableBundleResult.Invalid)
    }

    @Test
    fun `rejects downgrade below minSequence`() {
        val kp = generateKeyPair()
        val payload = samplePayload(sequence = 2)
        val envelope = wrapEnvelope(payload, signDer(payload, kp))

        val result = TimetableBundleCodec.decodeAndVerify(envelope, spkiBase64(kp), minSequence = 3)

        assertTrue(result is TimetableBundleResult.Invalid)
    }

    @Test
    fun `rejects booking outside TimeGrid bounds`() {
        val kp = generateKeyPair()
        val badBookings = """
            [
              {
                "day": "MON",
                "startHour": 17,
                "units": 2,
                "room": "204",
                "subject": "ADEC",
                "section": "2nd Yr CSE-A",
                "faculty": "RHS",
                "kind": "L",
                "batch": null
              }
            ]
        """.trimIndent()
        val payload = samplePayload(bookingsJson = badBookings)
        val envelope = wrapEnvelope(payload, signDer(payload, kp))

        val result = TimetableBundleCodec.decodeAndVerify(envelope, spkiBase64(kp))

        assertTrue(result is TimetableBundleResult.Invalid)
    }

    @Test
    fun `rejects empty bookings`() {
        val kp = generateKeyPair()
        val payload = samplePayload(bookingsJson = "[]")
        val envelope = wrapEnvelope(payload, signDer(payload, kp))

        val result = TimetableBundleCodec.decodeAndVerify(envelope, spkiBase64(kp))

        assertTrue(result is TimetableBundleResult.Invalid)
    }

    @Test
    fun `rejects unsupported schema version and wrong format`() {
        val kp = generateKeyPair()
        val payload = samplePayload()
        val sig = signDer(payload, kp)

        assertTrue(
            TimetableBundleCodec.decodeAndVerify(wrapEnvelope(payload, sig, schemaVersion = 99), spkiBase64(kp))
                is TimetableBundleResult.Invalid,
        )
        assertTrue(
            TimetableBundleCodec.decodeAndVerify(wrapEnvelope(payload, sig, format = "other"), spkiBase64(kp))
                is TimetableBundleResult.Invalid,
        )
    }

    @Test
    fun `SectionSeeder honours stemExceptions even without glossary entry`() {
        assertEquals("ECA-A", SectionSeeder.baseCode("ECA-A", Glossary.EMPTY, stemExceptions = setOf("ECA-A")))
        assertEquals("DIP", SectionSeeder.baseCode("DIP-A", Glossary.EMPTY, stemExceptions = setOf("ECA-A")))
    }

    @Test
    fun `RecurringSaturdays honours overrideSections including empty set`() {
        assertTrue(RecurringSaturdays.appliesTo("2nd Yr CSE-A", overrideSections = setOf("2nd Yr CSE-A")))
        assertFalse(RecurringSaturdays.appliesTo("1st Yr CSE-A", overrideSections = setOf("2nd Yr CSE-A")))
        assertFalse(RecurringSaturdays.appliesTo("1st Yr CSE-A", overrideSections = emptySet()))
    }

    @Test
    fun `signed baseline latest json verifies with pinned key and matches bundled CSV assets`() {
        val bundleFile = java.io.File("../timetables/latest.json")
        assertTrue("missing baseline ${bundleFile.absolutePath}", bundleFile.isFile)

        val result = TimetableBundleCodec.decodeAndVerify(bundleFile.readText())
        assertTrue("baseline latest.json failed verification: $result", result is TimetableBundleResult.Valid)
        val bundle = (result as TimetableBundleResult.Valid).bundle

        assertEquals(2, bundle.sequence)
        assertTrue(bundle.migrations.isEmpty())
        assertEquals("2027-even-r1", bundle.revision)
        assertEquals(2027, bundle.termHint?.year)
        assertEquals(SemesterType.EVEN, bundle.termHint?.type)
        assertEquals(com.attendo.core.model.AcademicCalendar.DEFAULT_2026_27.termStart, bundle.termHint?.startDate)
        assertEquals(com.attendo.core.model.AcademicCalendar.DEFAULT_2026_27.termEnd, bundle.termHint?.endDate)
        assertEquals(TimetableMigration.saturdayStarts(bundle.bookings, bundle.migrations).keys, bundle.recurringSaturdaySections)
        assertEquals(setOf("M-II", "VM-I", "EF-II", "EVS-I", "EM-II", "AEW-II"), bundle.stemExceptions)

        val csvBookings = TimetableCsv.mergeAdjacent(
            TimetableCsv.parse(java.io.File("../app/src/main/assets/timetable.csv").readText()).bookings,
        )
        val csvSubjects = Glossary.parse(java.io.File("../app/src/main/assets/subjects.csv").readText())
        val csvFaculty = Glossary.parse(java.io.File("../app/src/main/assets/faculty.csv").readText())

        assertEquals(csvBookings, bundle.bookings)
        assertEquals(csvSubjects, bundle.subjects)
        assertEquals(csvFaculty, bundle.faculty)
    }
}
