package com.attendo.ui.attendance

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.attendo.core.model.AcademicCalendar
import com.attendo.core.model.Semester
import com.attendo.core.model.SemesterType
import com.attendo.data.AppSettings
import com.attendo.data.SettingsStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.LocalDate

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PostTermCsvPromptTest {

    private lateinit var context: Context

    private val termStart = LocalDate.of(2026, 7, 28)
    private val termEnd = LocalDate.of(2026, 11, 20)
    private val afterTermEnd = LocalDate.of(2026, 11, 21)

    private val oddSemester = Semester(
        id = 7L,
        year = 2026,
        type = SemesterType.ODD,
        startDate = termStart,
        endDate = termEnd,
    )

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        context.getSharedPreferences(SettingsStore.FILE_NAME, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
    }

    @Test
    fun `one-time post-term CSV dialog shows once per termEnd and is not repeated on second launch`() {
        val firstLaunchStore = SettingsStore(context)
        val key = postTermPromptKey(oddSemester, termEnd)

        assertTrue(
            "Dialog should show on first launch after termEnd with tracked attendance",
            shouldShowPostTermCsvDialog(
                today = afterTermEnd,
                termEnd = termEnd,
                hasTrackedAttendance = true,
                promptKey = key,
                dismissedKey = firstLaunchStore.postTermCsvPromptDismissedKey.value,
            ),
        )

        // User dismisses or clicks Export CSV.
        firstLaunchStore.dismissPostTermCsvPrompt(key)
        assertEquals(key, firstLaunchStore.postTermCsvPromptDismissedKey.value)

        // Simulate a second app launch with a fresh SettingsStore reading SharedPreferences.
        val secondLaunchStore = SettingsStore(context)
        assertFalse(
            "Dialog must NOT reappear on second launch for the same termEnd",
            shouldShowPostTermCsvDialog(
                today = afterTermEnd.plusDays(3),
                termEnd = termEnd,
                hasTrackedAttendance = true,
                promptKey = key,
                dismissedKey = secondLaunchStore.postTermCsvPromptDismissedKey.value,
            ),
        )
    }

    @Test
    fun `dashboard CSV quick action is visible only after termEnd with tracked attendance and hides after rollover`() {
        assertFalse(
            "Action must be hidden on termEnd itself",
            shouldShowPostTermCsvAction(
                today = termEnd,
                termEnd = termEnd,
                hasTrackedAttendance = true,
            ),
        )
        assertFalse(
            "Action must be hidden when no attendance was tracked",
            shouldShowPostTermCsvAction(
                today = afterTermEnd,
                termEnd = termEnd,
                hasTrackedAttendance = false,
            ),
        )
        assertTrue(
            "Action must be visible after termEnd when attendance was tracked",
            shouldShowPostTermCsvAction(
                today = afterTermEnd,
                termEnd = termEnd,
                hasTrackedAttendance = true,
            ),
        )

        // After rolling over to Even 2027 (termEnd in May 2027), today <= newTermEnd -> hidden.
        val evenTermEnd = LocalDate.of(2027, 5, 15)
        assertFalse(
            "Action must hide after rollover to a new semester",
            shouldShowPostTermCsvAction(
                today = LocalDate.of(2027, 1, 10),
                termEnd = evenTermEnd,
                hasTrackedAttendance = true,
            ),
        )
    }

    @Test
    fun `AppReset preference clear and reload resets the one-time prompt marker`() {
        val store = SettingsStore(context)
        val key = postTermPromptKey(oddSemester, termEnd)
        store.dismissPostTermCsvPrompt(key)
        assertEquals(key, store.postTermCsvPromptDismissedKey.value)

        // Mirrors AppReset.clearEverything(): clear attendo-settings prefs and call settings.reload().
        context.getSharedPreferences(SettingsStore.FILE_NAME, Context.MODE_PRIVATE)
            .edit()
            .clear()
            .commit()
        store.reload()

        assertNull(store.postTermCsvPromptDismissedKey.value)
        assertTrue(
            shouldShowPostTermCsvDialog(
                today = afterTermEnd,
                termEnd = termEnd,
                hasTrackedAttendance = true,
                promptKey = key,
                dismissedKey = store.postTermCsvPromptDismissedKey.value,
            ),
        )
    }

    @Test
    fun `replaceAll on rollover clears the previous semester prompt marker`() {
        val store = SettingsStore(context)
        val key = postTermPromptKey(oddSemester, termEnd)
        store.dismissPostTermCsvPrompt(key)
        assertEquals(key, store.postTermCsvPromptDismissedKey.value)

        store.replaceAll(
            AppSettings(
                calendar = AcademicCalendar(
                    termStart = LocalDate.of(2027, 1, 5),
                    termEnd = LocalDate.of(2027, 5, 15),
                ),
            ),
        )

        assertNull(store.postTermCsvPromptDismissedKey.value)
    }

    @Test
    fun `post-term dialog copy mentions Data and backup and does not mention PDF`() {
        val body = postTermCsvDialogBody(oddSemester.label, termEnd)

        assertTrue("Dialog body should mention Data & backup", body.contains("Data & backup"))
        assertTrue("Dialog body should mention CSV", body.contains("CSV"))
        assertFalse("Dialog body must not offer standalone PDF export", body.contains("PDF", ignoreCase = true))
    }

    @Test
    fun `post-term CSV dialog disables outside-tap dismissal in DashboardScreen`() {
        val source = generateSequence(java.io.File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .map { java.io.File(it, "app/src/main/kotlin/com/attendo/ui/attendance/DashboardScreen.kt") }
            .first(java.io.File::exists)
            .readText()
        val dialogBlock = source.substringAfter("private fun PostTermCsvExportDialog")
            .substringBefore("@Composable")

        assertTrue(
            "PostTermCsvExportDialog must set DialogProperties(dismissOnClickOutside = false)",
            dialogBlock.contains("dismissOnClickOutside = false"),
        )
        assertTrue(
            "PostTermCsvExportDialog must not persist dismissal on onDismissRequest",
            dialogBlock.contains("onDismissRequest = {}"),
        )
    }

    @Test
    fun `Today card shows Term ended after termEnd instead of Not a teaching day`() {
        val text = todayCardEmptyText(today = afterTermEnd, termEnd = termEnd, plan = null)

        assertEquals("Term ended on 20 Nov 2026.", text)
    }
}
