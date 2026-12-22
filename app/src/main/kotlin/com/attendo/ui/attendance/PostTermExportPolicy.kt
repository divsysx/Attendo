package com.attendo.ui.attendance

import com.attendo.core.model.Semester
import com.attendo.ui.fullLabel
import java.time.LocalDate

/**
 * Pure gating and copy for the post-semester CSV export prompt and calm Dashboard quick action.
 */
internal fun postTermPromptKey(semester: Semester?, termEnd: LocalDate): String =
    if (semester != null) "sem:${semester.year}:${semester.type.name}:$termEnd" else "end:$termEnd"

internal fun shouldShowPostTermCsvAction(
    today: LocalDate,
    termEnd: LocalDate,
    hasTrackedAttendance: Boolean,
): Boolean = today.isAfter(termEnd) && hasTrackedAttendance

internal fun shouldShowPostTermCsvDialog(
    today: LocalDate,
    termEnd: LocalDate,
    hasTrackedAttendance: Boolean,
    promptKey: String,
    dismissedKey: String?,
): Boolean = shouldShowPostTermCsvAction(today, termEnd, hasTrackedAttendance) &&
    dismissedKey != promptKey

internal const val POST_TERM_CSV_ACTION_LABEL: String = "Export attendance CSV"

internal const val POST_TERM_CSV_DIALOG_TITLE: String = "Semester ended"

internal const val POST_TERM_CSV_DIALOG_EXPORT: String = "Export CSV"

internal const val POST_TERM_CSV_DIALOG_DISMISS: String = "Dismiss"

internal fun postTermCsvDialogBody(semesterLabel: String?, termEnd: LocalDate): String {
    val subject = semesterLabel ?: "Your semester"
    return "$subject ended on ${termEnd.fullLabel()}. You can export a CSV copy of your " +
        "attendance record now.\n\n" +
        "You can export it again anytime in Settings → Data & backup."
}
