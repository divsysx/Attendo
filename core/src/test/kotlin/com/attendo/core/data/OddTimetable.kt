package com.attendo.core.data

import java.io.File

/** Keep the signed September edition for pre-rollover seeding and migration tests. */
internal val oddTimetable: TimetableBundle by lazy {
    val raw = File("../fixtures/timetables/2026-odd-r1.json").readText()
    val result = TimetableBundleCodec.decodeAndVerify(raw)
    check(result is TimetableBundleResult.Valid) { result.toString() }
    result.bundle
}
