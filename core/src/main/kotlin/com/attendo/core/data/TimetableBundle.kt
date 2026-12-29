package com.attendo.core.data

import com.attendo.core.json.CanonicalJson
import com.attendo.core.model.RoomBooking
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.core.model.SessionKind
import com.attendo.core.model.TimeGrid
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.ByteArrayOutputStream
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.util.Base64

/**
 * Optional semester identity and date range carried by a timetable bundle.
 *
 * Drives automatic rollover detection when a new semester's OTA bundle lands: identity is
 * `(year, type)` — dates are used only to initialise the new semester's default calendar.
 */
data class TermHint(
    val year: Int,
    val type: SemesterType,
    val startDate: LocalDate,
    val endDate: LocalDate,
) {
    init {
        // Delegates year & date-order invariants to Semester.
        toSemester()
    }

    fun toSemester(): Semester = Semester(
        year = year,
        type = type,
        startDate = startDate,
        endDate = endDate,
    )
}

/**
 * One mid-semester cutover rule carried by a timetable bundle.
 *
 * [sequence] identifies which bundle edition introduced the cutover, [effectiveFrom] is the
 * date new slots begin (retiring old ones the day before), [renames] maps old subject codes
 * to new ones, and [introduced] lists brand-new subject codes that did not exist before
 * [effectiveFrom].
 */
data class TimetableCutover(
    val sequence: Int,
    val effectiveFrom: LocalDate,
    val renames: Map<String, String> = emptyMap(),
    val introduced: Set<String> = emptySet(),
) {
    init {
        require(sequence >= 1) { "cutover sequence must be >= 1, got $sequence" }
    }
}

/**
 * A validated, cryptographically verified OTA timetable bundle (`latest.json`).
 */
data class TimetableBundle(
    val sequence: Int,
    val revision: String,
    val publishedAt: Instant,
    val termHint: TermHint?,
    val stemExceptions: Set<String>,
    val recurringSaturdaySections: Set<String>,
    val migrations: List<TimetableCutover>,
    val subjects: Glossary,
    val faculty: Glossary,
    val bookings: List<RoomBooking>,
    val saturdayEffectiveFrom: Map<String, LocalDate> = emptyMap(),
)

sealed interface TimetableBundleResult {
    data class Valid(val bundle: TimetableBundle) : TimetableBundleResult
    data class Invalid(val reason: String) : TimetableBundleResult
}

/**
 * Decodes, cryptographically verifies (ECDSA P-256 SHA-256), and strictly validates
 * `attendo-timetable` v1 JSON bundles.
 *
 * Fail-closed at every stage: invalid JSON, unsupported format/schemaVersion, bad signature,
 * sequence downgrade, empty bookings, or any malformed booking/cutover rejects the entire bundle.
 */
object TimetableBundleCodec {

    const val FORMAT: String = "attendo-timetable"
    const val SCHEMA_VERSION: Int = 1
    const val SIGNATURE_ALGORITHM: String = "ecdsa-p256-sha256"

    /**
     * Pinned X.509 SPKI Base64 ECDSA P-256 public key for official Attendo timetable bundles.
     *
     * Consumed identically by Android API 26–35 (`X509EncodedKeySpec`), JVM 17, and WebCrypto
     * (`crypto.subtle.importKey("spki", ...)`). The matching private key lives strictly outside
     * git (`~/.attendo/keys/timetable-signing.pem`).
     */
    const val PINNED_PUBLIC_KEY_SPKI: String =
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE713UsVkRLDDab6VHFx5P/Pca4XDm41jDALt4WPhIy+LVPjzmvtyinCkdur5gTJR6BvzyPJSniy5EelURRouQjg=="

    private val json = Json {
        ignoreUnknownKeys = false
        isLenient = false
    }

    fun decodeAndVerify(
        rawJson: String,
        publicKeySpkiBase64: String = PINNED_PUBLIC_KEY_SPKI,
        minSequence: Int = 1,
    ): TimetableBundleResult {
        val root = runCatching { Json.parseToJsonElement(rawJson) as? JsonObject }.getOrNull()
            ?: return TimetableBundleResult.Invalid("Bundle is not a JSON object")

        val format = root["format"]?.jsonPrimitive?.takeIf { it.isString }?.content
        if (format != FORMAT) {
            return TimetableBundleResult.Invalid("Unsupported bundle format: $format")
        }

        val schemaVersion = root["schemaVersion"]?.jsonPrimitive?.intOrNull
        if (schemaVersion != SCHEMA_VERSION) {
            return TimetableBundleResult.Invalid("Unsupported bundle schemaVersion: $schemaVersion")
        }

        val signatureObj = runCatching { root["signature"]?.jsonObject }.getOrNull()
            ?: return TimetableBundleResult.Invalid("Missing signature object")
        val algorithm = signatureObj["algorithm"]?.jsonPrimitive?.takeIf { it.isString }?.content
        if (!SIGNATURE_ALGORITHM.equals(algorithm, ignoreCase = true)) {
            return TimetableBundleResult.Invalid("Unsupported signature algorithm: $algorithm")
        }
        val signatureValue = signatureObj["value"]?.jsonPrimitive?.takeIf { it.isString }?.content
            ?.takeIf { it.isNotBlank() }
            ?: return TimetableBundleResult.Invalid("Missing signature value")

        val payloadElement = runCatching { root["payload"]?.jsonObject }.getOrNull()
            ?: return TimetableBundleResult.Invalid("Missing payload object")

        val canonicalBytes = CanonicalJson.stringify(payloadElement).toByteArray(Charsets.UTF_8)
        if (!verifySignature(canonicalBytes, signatureValue, publicKeySpkiBase64)) {
            return TimetableBundleResult.Invalid("Invalid bundle signature")
        }

        val wire = runCatching {
            json.decodeFromJsonElement(WirePayload.serializer(), payloadElement)
        }.getOrElse { error ->
            return TimetableBundleResult.Invalid("Malformed bundle payload: ${error.message}")
        }

        return validate(wire, minSequence)
    }

    private fun validate(wire: WirePayload, minSequence: Int): TimetableBundleResult {
        if (wire.sequence < 1) {
            return TimetableBundleResult.Invalid("sequence must be >= 1")
        }
        if (wire.sequence < minSequence) {
            return TimetableBundleResult.Invalid(
                "sequence ${wire.sequence} is older than minimum required $minSequence",
            )
        }
        val revision = wire.revision.trim()
        if (revision.isEmpty()) {
            return TimetableBundleResult.Invalid("revision must not be blank")
        }
        val publishedAt = runCatching { Instant.parse(wire.publishedAt) }.getOrNull()
            ?: return TimetableBundleResult.Invalid("Invalid publishedAt: ${wire.publishedAt}")

        val termHint = wire.termHint?.let { hint ->
            val type = SemesterType.entries.firstOrNull { it.name.equals(hint.type.trim(), ignoreCase = true) }
                ?: return TimetableBundleResult.Invalid("Invalid termHint.type: ${hint.type}")
            val start = runCatching { LocalDate.parse(hint.startDate) }.getOrNull()
                ?: return TimetableBundleResult.Invalid("Invalid termHint.startDate: ${hint.startDate}")
            val end = runCatching { LocalDate.parse(hint.endDate) }.getOrNull()
                ?: return TimetableBundleResult.Invalid("Invalid termHint.endDate: ${hint.endDate}")
            runCatching { TermHint(hint.year, type, start, end) }.getOrElse {
                return TimetableBundleResult.Invalid("Invalid termHint: ${it.message}")
            }
        }

        val stemExceptions = wire.stemExceptions.map { it.trim().uppercase() }
        if (stemExceptions.any { it.isEmpty() }) {
            return TimetableBundleResult.Invalid("stemExceptions contains a blank entry")
        }

        val recurringSaturdays = wire.recurringSaturdaySections.map { it.trim() }
        if (recurringSaturdays.any { it.isEmpty() }) {
            return TimetableBundleResult.Invalid("recurringSaturdaySections contains a blank entry")
        }

        val saturdayEffectiveFrom = wire.saturdayEffectiveFrom.mapValues { (section, date) ->
            if (section.isBlank() || section != section.trim()) {
                return TimetableBundleResult.Invalid("Invalid saturdayEffectiveFrom section")
            }
            runCatching { LocalDate.parse(date) }.getOrNull()
                ?: return TimetableBundleResult.Invalid("Invalid saturdayEffectiveFrom date for $section")
        }
        val migrations = mutableListOf<TimetableCutover>()
        var lastSeq = 0
        for ((index, cutover) in wire.migrations.withIndex()) {
            if (cutover.sequence < 1 || cutover.sequence > wire.sequence) {
                return TimetableBundleResult.Invalid(
                    "migrations[$index].sequence (${cutover.sequence}) out of range 1..${wire.sequence}",
                )
            }
            if (cutover.sequence <= lastSeq) {
                return TimetableBundleResult.Invalid("migrations must have strictly increasing sequences")
            }
            lastSeq = cutover.sequence
            val effectiveFrom = runCatching { LocalDate.parse(cutover.effectiveFrom) }.getOrNull()
                ?: return TimetableBundleResult.Invalid(
                    "migrations[$index].effectiveFrom invalid: ${cutover.effectiveFrom}",
                )
            val renames = LinkedHashMap<String, String>()
            for ((from, to) in cutover.renames) {
                val f = from.trim().uppercase()
                val t = to.trim().uppercase()
                if (f.isEmpty() || t.isEmpty()) {
                    return TimetableBundleResult.Invalid("migrations[$index].renames has blank key or value")
                }
                renames[f] = t
            }
            val introduced = cutover.introduced.map { it.trim().uppercase() }
            if (introduced.any { it.isEmpty() }) {
                return TimetableBundleResult.Invalid("migrations[$index].introduced has blank entry")
            }
            migrations += TimetableCutover(
                sequence = cutover.sequence,
                effectiveFrom = effectiveFrom,
                renames = renames,
                introduced = introduced.toSet(),
            )
        }

        if (wire.bookings.isEmpty()) {
            return TimetableBundleResult.Invalid("bookings must not be empty")
        }

        val bookings = mutableListOf<RoomBooking>()
        for ((index, b) in wire.bookings.withIndex()) {
            val day = parseDay(b.day)
                ?: return TimetableBundleResult.Invalid("bookings[$index].day invalid: ${b.day}")
            if (!TimeGrid.fits(b.startHour, b.units)) {
                return TimetableBundleResult.Invalid(
                    "bookings[$index] (${b.startHour} +${b.units}h) does not fit TimeGrid",
                )
            }
            val subject = b.subject.trim()
            val section = b.section.trim()
            if (subject.isEmpty() || section.isEmpty()) {
                return TimetableBundleResult.Invalid("bookings[$index] missing subject or section")
            }
            val room = b.room?.trim()?.ifBlank { null }
            val faculty = b.faculty?.trim()?.ifBlank { null }
            val batch = b.batch?.trim()?.ifBlank { null }
            val kind = parseKind(b.kind)
                ?: return TimetableBundleResult.Invalid("bookings[$index].kind invalid: ${b.kind}")

            bookings += RoomBooking(
                dayOfWeek = day,
                startHour = b.startHour,
                units = b.units,
                room = room,
                subject = subject,
                section = section,
                faculty = faculty,
                kind = kind,
                batch = batch,
            )
        }

        if (bookings.none { it.section.isNotBlank() }) {
            return TimetableBundleResult.Invalid("bookings must contain at least one section")
        }

        val subjectsMap = LinkedHashMap<String, String>()
        for ((code, name) in wire.subjects) {
            val c = code.trim().uppercase()
            val n = name.trim()
            if (c.isEmpty() || n.isEmpty()) {
                return TimetableBundleResult.Invalid("subjects contains a blank code or name")
            }
            subjectsMap[c] = n
        }

        val facultyMap = LinkedHashMap<String, String>()
        for ((code, name) in wire.faculty) {
            val c = code.trim().uppercase()
            val n = name.trim()
            if (c.isEmpty() || n.isEmpty()) {
                return TimetableBundleResult.Invalid("faculty contains a blank code or name")
            }
            facultyMap[c] = n
        }

        return TimetableBundleResult.Valid(
            TimetableBundle(
                sequence = wire.sequence,
                revision = revision,
                publishedAt = publishedAt,
                termHint = termHint,
                stemExceptions = stemExceptions.toSet(),
                recurringSaturdaySections = recurringSaturdays.toSet(),
                saturdayEffectiveFrom = saturdayEffectiveFrom,
                migrations = migrations,
                subjects = Glossary(subjectsMap),
                faculty = Glossary(facultyMap),
                bookings = TimetableCsv.mergeAdjacent(bookings),
            ),
        )
    }

    private fun parseDay(raw: String): DayOfWeek? = TimetableCsv.parseDay(raw)

    private fun parseKind(raw: String?): SessionKind? = when (raw?.trim()?.uppercase()) {
        null, "", "L", "LECTURE" -> SessionKind.LECTURE
        "P", "PRACTICAL", "LAB" -> SessionKind.PRACTICAL
        "T", "TUTORIAL" -> SessionKind.TUTORIAL
        else -> null
    }

    private fun verifySignature(
        message: ByteArray,
        signatureBase64: String,
        publicKeySpkiBase64: String,
    ): Boolean = runCatching {
        val keyBytes = Base64.getDecoder().decode(publicKeySpkiBase64.trim())
        val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(keyBytes))
        val sigBytes = Base64.getDecoder().decode(signatureBase64.trim())
        val derBytes = if (sigBytes.size == 64 && sigBytes[0] != 0x30.toByte()) {
            p1363ToDer(sigBytes)
        } else {
            sigBytes
        }
        val verifier = Signature.getInstance("SHA256withECDSA")
        verifier.initVerify(publicKey)
        verifier.update(message)
        verifier.verify(derBytes)
    }.getOrDefault(false)

    /** Converts a 64-byte IEEE P1363 ECDSA P-256 signature (`r || s`) to ASN.1 DER for JCA. */
    private fun p1363ToDer(raw: ByteArray): ByteArray {
        fun encodeInt(slice: ByteArray): ByteArray {
            var start = 0
            while (start < slice.size - 1 && slice[start] == 0.toByte()) start++
            val needsZeroPad = (slice[start].toInt() and 0x80) != 0
            val len = (slice.size - start) + if (needsZeroPad) 1 else 0
            val out = ByteArrayOutputStream(len + 2)
            out.write(0x02)
            out.write(len)
            if (needsZeroPad) out.write(0x00)
            out.write(slice, start, slice.size - start)
            return out.toByteArray()
        }

        val r = encodeInt(raw.copyOfRange(0, 32))
        val s = encodeInt(raw.copyOfRange(32, 64))
        val seqLen = r.size + s.size
        val out = ByteArrayOutputStream(seqLen + 3)
        out.write(0x30)
        if (seqLen >= 128) {
            out.write(0x81)
        }
        out.write(seqLen)
        out.write(r)
        out.write(s)
        return out.toByteArray()
    }

    @Serializable
    private data class WirePayload(
        val sequence: Int,
        val revision: String,
        val publishedAt: String,
        val termHint: WireTermHint? = null,
        val stemExceptions: List<String> = emptyList(),
        val recurringSaturdaySections: List<String> = emptyList(),
        val saturdayEffectiveFrom: Map<String, String> = emptyMap(),
        val migrations: List<WireCutover> = emptyList(),
        val subjects: Map<String, String> = emptyMap(),
        val faculty: Map<String, String> = emptyMap(),
        val bookings: List<WireBooking> = emptyList(),
    )

    @Serializable
    private data class WireTermHint(
        val year: Int,
        val type: String,
        val startDate: String,
        val endDate: String,
    )

    @Serializable
    private data class WireCutover(
        val sequence: Int,
        val effectiveFrom: String,
        val renames: Map<String, String> = emptyMap(),
        val introduced: List<String> = emptyList(),
    )

    @Serializable
    private data class WireBooking(
        val day: String,
        val startHour: Int,
        val units: Int,
        val room: String? = null,
        val subject: String,
        val section: String,
        val faculty: String? = null,
        val kind: String = "L",
        val batch: String? = null,
    )
}
