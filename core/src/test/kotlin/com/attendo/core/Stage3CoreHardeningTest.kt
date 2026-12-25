package com.attendo.core

import com.attendo.core.backup.AttendanceCsv
import com.attendo.core.backup.BackupFixtures
import com.attendo.core.backup.BackupSnapshot
import com.attendo.core.data.Glossary
import com.attendo.core.data.SectionSeeder
import com.attendo.core.data.TimetableBundleCodec
import com.attendo.core.data.TimetableBundleResult
import com.attendo.core.data.TimetableCsv
import com.attendo.core.data.TimetableCutover
import com.attendo.core.data.TimetableMigration
import com.attendo.core.json.CanonicalJson
import com.attendo.core.model.Course
import com.attendo.core.model.Percent
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.SessionKind
import com.attendo.core.model.SessionPattern
import com.attendo.core.update.ApkGate
import com.attendo.core.update.ApkVerification
import com.attendo.core.update.AppVersionRef
import com.attendo.core.update.GitHubReleaseParser
import com.attendo.core.update.UpdateManifest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import java.time.DayOfWeek
import java.time.LocalDate
import java.util.Base64

class Stage3CoreHardeningTest {

    @Test
    fun `M5 AttendanceCsv prepends UTF-8 BOM and neutralizes leading formula triggers`() {
        val evilCourse = BackupFixtures.adec.copy(
            name = "=HYPERLINK(\"https://evil.example\",\"Click\")",
        )
        val dashNoteSession = BackupFixtures.fullyAttended.copy(
            room = "@Lab-1",
            note = "- missed first 10 mins",
        )
        val plusNoteSession = BackupFixtures.halfAttended.copy(
            note = "+15 mins extra",
        )
        val tabNoteSession = BackupFixtures.shortened.copy(
            note = "\tcmd",
        )

        val csv = AttendanceCsv.export(
            BackupSnapshot(
                courses = listOf(evilCourse),
                sessions = listOf(dashNoteSession, plusNoteSession, tabNoteSession),
            ),
        )

        assertTrue("CSV must start with UTF-8 BOM for Excel en-dash compatibility", csv.startsWith("\uFEFF"))
        assertTrue("En-dash slot label must remain intact", csv.contains("9–11 AM"))

        val dataRows = csv.removePrefix("\uFEFF").trimEnd('\n').lines().drop(1)
            .map(TimetableCsv::splitCsv)
        assertEquals(3, dataRows.size)

        val columns = AttendanceCsv.HEADER.split(",")
        fun List<String>.col(name: String): String = this[columns.indexOf(name)]

        assertTrue(dataRows[0].col("course_name").startsWith("'="))
        assertTrue(dataRows[0].col("room").startsWith("'@"))
        assertEquals("'- missed first 10 mins", dataRows[0].col("note"))
        assertEquals("'+15 mins extra", dataRows[1].col("note"))
        assertTrue(dataRows[2].col("note").startsWith("'\t"))
    }

    @Test
    fun `M6 ApkGate rejects APK whose versionCode disagrees with manifest versionCode`() {
        val installed = AppVersionRef(name = "1.1", code = 2)
        val manifest = UpdateManifest(
            versionName = "1.3",
            versionCode = 5,
            apkUrl = "https://github.com/divsysx/Attendo/releases/download/v1.3/attendo-1.3.apk",
        )

        val verdict = ApkGate.decide(
            manifest = manifest,
            installed = installed,
            apkPackage = ApkGate.EXPECTED_PACKAGE,
            apkVersionCode = 4, // Newer than installed (2), but NOT the release manifest's code (5)!
            signerSha256 = ApkGate.RELEASE_SIGNER_SHA256,
            fileSha256 = "a".repeat(64),
        )

        assertFalse(
            "APK with versionCode != manifest.versionCode must be rejected, got $verdict",
            verdict is ApkVerification.Verified,
        )
        assertNotEquals(ApkVerification.WrongPackage, verdict)
    }

    @Test
    fun `M6 GitHubReleaseParser distinguishes published sha256 sidecar from legacy release without one`() {
        val withSidecarJson = """
            {
              "tag_name": "v1.2",
              "name": "Attendo 1.2 (3)",
              "body": "Notes",
              "assets": [
                {
                  "name": "attendo-1.2.apk",
                  "size": 1000,
                  "browser_download_url": "https://github.com/divsysx/Attendo/releases/download/v1.2/attendo-1.2.apk"
                },
                {
                  "name": "attendo-1.2.apk.sha256",
                  "size": 96,
                  "browser_download_url": "https://github.com/divsysx/Attendo/releases/download/v1.2/attendo-1.2.apk.sha256"
                }
              ]
            }
        """.trimIndent()
        val withoutSidecarJson = """
            {
              "tag_name": "v1.0",
              "name": "Attendo 1.0",
              "body": "Legacy",
              "assets": [
                {
                  "name": "Attendo-1.0.apk",
                  "size": 1000,
                  "browser_download_url": "https://github.com/divsysx/Attendo/releases/download/v1.0/Attendo-1.0.apk"
                }
              ]
            }
        """.trimIndent()

        val modern = GitHubReleaseParser.parseLatest(withSidecarJson).getOrThrow()
        val legacy = GitHubReleaseParser.parseLatest(withoutSidecarJson).getOrThrow()

        // A modern release with a published sidecar must not compare equal to one without a sidecar.
        assertNotEquals(
            "Manifest must record published checksum asset presence/URL",
            modern.copy(versionName = "1.0", versionCode = null, title = "Attendo 1.0", notes = "Legacy", apkUrl = legacy.apkUrl),
            legacy,
        )
    }

    @Test
    fun `M7 TimetableBundleCodec normalizes lowercase migration renames and introduced codes`() {
        val gen = KeyPairGenerator.getInstance("EC")
        gen.initialize(ECGenParameterSpec("secp256r1"))
        val kp = gen.generateKeyPair()
        val spki = Base64.getEncoder().encodeToString(kp.public.encoded)

        val payload = """
            {
              "sequence": 2,
              "revision": "2026-odd-r2",
              "publishedAt": "2026-09-17T00:00:00Z",
              "termHint": {
                "year": 2026,
                "type": "ODD",
                "startDate": "2026-07-28",
                "endDate": "2026-11-20"
              },
              "stemExceptions": ["eca-a"],
              "recurringSaturdaySections": ["1st Yr CSE-A"],
              "migrations": [
                {
                  "sequence": 2,
                  "effectiveFrom": "2026-09-17",
                  "renames": { " sfl ": " fit india " },
                  "introduced": [" mldl ", "de"]
                }
              ],
              "subjects": { "mldl": "Machine Learning" },
              "faculty": {},
              "bookings": [
                {
                  "day": "MON",
                  "startHour": 9,
                  "units": 2,
                  "room": "204",
                  "subject": "MLDL",
                  "section": "4th Yr CSE-A",
                  "faculty": null,
                  "kind": "P",
                  "batch": null
                }
              ]
            }
        """.trimIndent()
        val canonical = CanonicalJson.stringify(Json.parseToJsonElement(payload))
        val sig = Signature.getInstance("SHA256withECDSA")
        sig.initSign(kp.private)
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

        val decoded = TimetableBundleCodec.decodeAndVerify(envelope, spki)
        assertTrue("Expected valid bundle, got $decoded", decoded is TimetableBundleResult.Valid)
        val bundle = (decoded as TimetableBundleResult.Valid).bundle

        assertEquals(mapOf("SFL" to "FIT INDIA"), bundle.migrations.single().renames)
        assertEquals(setOf("MLDL", "DE"), bundle.migrations.single().introduced)
        assertEquals(
            LocalDate.of(2026, 9, 17),
            TimetableMigration.effectiveFromFor("MLDL Lab", LocalDate.of(2026, 7, 28), bundle.migrations),
        )
        assertEquals(
            LocalDate.of(2026, 9, 17),
            TimetableMigration.effectiveFromFor("mldl lab", LocalDate.of(2026, 7, 28), bundle.migrations),
        )
    }

    @Test
    fun `H7 TimetableMigration plan preserves later per-proposal effectiveFrom across multi-cutover skip`() {
        val cutovers = listOf(
            TimetableCutover(sequence = 2, effectiveFrom = LocalDate.of(2026, 9, 17)),
            TimetableCutover(
                sequence = 3,
                effectiveFrom = LocalDate.of(2026, 10, 15),
                renames = mapOf("OLD3" to "NEW3"),
                introduced = setOf("NEW3"),
            ),
        )
        val existingCourses = listOf(
            Course(id = 1L, name = "ADEC", code = "ADEC", targetPercent = Percent.DEFAULT_TARGET),
            Course(id = 2L, name = "Old Paper", code = "OLD3", targetPercent = Percent.DEFAULT_TARGET),
        )
        val existingPatterns = listOf(
            SessionPattern(
                id = 10L,
                courseId = 1L,
                dayOfWeek = DayOfWeek.MONDAY,
                startHour = 9,
                units = 2,
                kind = SessionKind.LECTURE,
                room = "204",
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ),
            SessionPattern(
                id = 20L,
                courseId = 2L,
                dayOfWeek = DayOfWeek.TUESDAY,
                startHour = 10,
                units = 1,
                kind = SessionKind.LECTURE,
                room = "101",
                effectiveFrom = LocalDate.of(2026, 7, 28),
            ),
        )
        val bookings = listOf(
            RoomBooking(DayOfWeek.MONDAY, 9, 2, "318", "ADEC", "2nd Yr CSE-A", null, SessionKind.LECTURE, null),
            RoomBooking(DayOfWeek.TUESDAY, 11, 1, "102", "NEW3", "2nd Yr CSE-A", null, SessionKind.LECTURE, null),
        )
        val firstCutoverDate = cutovers.first().effectiveFrom
        val incoming = SectionSeeder.plan(
            bookings = bookings,
            section = "2nd Yr CSE-A",
            termStart = firstCutoverDate,
            subjects = Glossary.EMPTY,
            startFor = { code -> TimetableMigration.effectiveFromFor(code, firstCutoverDate, cutovers) },
        ).proposals

        val plan = TimetableMigration.plan(
            courses = existingCourses,
            patterns = existingPatterns,
            incoming = incoming,
            effectiveFrom = firstCutoverDate,
            renames = TimetableMigration.composeRenames(cutovers),
        )

        val adecAdded = plan.changes.single { it.courseId == 1L }.added.single()
        val new3Added = plan.changes.single { it.courseId == 2L }.added.single()

        assertEquals(LocalDate.of(2026, 9, 17), adecAdded.effectiveFrom)
        assertEquals(LocalDate.of(2026, 10, 15), new3Added.effectiveFrom)
    }
}
