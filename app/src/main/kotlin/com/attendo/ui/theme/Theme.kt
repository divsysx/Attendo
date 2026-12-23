package com.attendo.ui.theme

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ProvidableCompositionLocal
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import com.attendo.core.engine.DayMark

/**
 * The colours for the seven [DayMark] bands, resolved for the current light/dark mode.
 *
 * These live outside [MaterialTheme.colorScheme] because they carry meaning the scheme
 * has no slot for: amber here is *partially attended*, crimson is *absent*, emerald is
 * *full*, and cobalt is *awaiting review*. Passing them through a composition local keeps
 * every screen — calendar cell, gauge, history row, status pill — drawing the same band
 * from one contrast-verified definition, immune to Android wallpaper dynamic colours.
 */
@Immutable
data class BandColors(
    val full: Color,
    val onFull: Color,
    val fullFg: Color,
    val partial: Color,
    val onPartial: Color,
    val partialFg: Color,
    val absent: Color,
    val onAbsent: Color,
    val absentFg: Color,
    val pending: Color,
    val onPending: Color,
    val pendingFg: Color,
    val cancelled: Color,
    val onCancelled: Color,
    val cancelledFg: Color,
    val notCounted: Color,
    val onNotCounted: Color,
    val notCountedFg: Color,
    val none: Color,
    val onNone: Color,
) {
    /** Fill colour for a pill or calendar cell in [mark]'s band. */
    fun containerFor(mark: DayMark): Color = when (mark) {
        DayMark.FULL -> full
        DayMark.PARTIAL -> partial
        DayMark.ABSENT -> absent
        DayMark.AWAITING_REVIEW -> pending
        DayMark.ALL_CANCELLED -> cancelled
        DayMark.NOT_COUNTED -> notCounted
        DayMark.NO_CLASS -> none
    }

    /** Text colour to use on top of [containerFor]. */
    fun contentFor(mark: DayMark): Color = when (mark) {
        DayMark.FULL -> onFull
        DayMark.PARTIAL -> onPartial
        DayMark.ABSENT -> onAbsent
        DayMark.AWAITING_REVIEW -> onPending
        DayMark.ALL_CANCELLED -> onCancelled
        DayMark.NOT_COUNTED -> onNotCounted
        DayMark.NO_CLASS -> onNone
    }

    /** Foreground colour to use directly on `bg.surface` / `bg.canvas` (gauges, swatches, status text). */
    fun fgOnSurfaceFor(mark: DayMark): Color = when (mark) {
        DayMark.FULL -> fullFg
        DayMark.PARTIAL -> partialFg
        DayMark.ABSENT -> absentFg
        DayMark.AWAITING_REVIEW -> pendingFg
        DayMark.ALL_CANCELLED -> cancelledFg
        DayMark.NOT_COUNTED -> notCountedFg
        DayMark.NO_CLASS -> onNone
    }
}

val LocalBandColors: ProvidableCompositionLocal<BandColors> =
    staticCompositionLocalOf { error("BandColors requested outside AttendoTheme") }

/** Whether the active theme is dark, used for subtle Obsidian Ink top-edge card highlights. */
val LocalIsDarkTheme: ProvidableCompositionLocal<Boolean> =
    staticCompositionLocalOf { false }

/**
 * Whether system animations are disabled (`ANIMATOR_DURATION_SCALE == 0`).
 * Every micro-interaction (gauge fill, numeric roll, press scale, disclosure reveal) checks this.
 */
val LocalReducedMotion: ProvidableCompositionLocal<Boolean> =
    staticCompositionLocalOf { false }

/**
 * Whether Settings and sub-pages auto-expand passive educational prose behind `ⓘ` toggles.
 * Defaults to `false` so repeat users see crisp Title + 1-line state + `ⓘ`.
 */
val LocalShowDetailedExplanations: ProvidableCompositionLocal<Boolean> =
    staticCompositionLocalOf { false }

/** Shorthand for `LocalBandColors.current`. */
val bands: BandColors
    @Composable get() = LocalBandColors.current

/** Optional top-edge highlight colour for grouped dark surfaces (`rgba(255,255,255,0.06)`). */
val DarkTopEdgeHighlight: Color = ObsidianEdgeHighlight

private val LightScheme = lightColorScheme(
    primary = MonochromePrimaryLight,
    onPrimary = MonochromeOnPrimaryLight,
    primaryContainer = MonochromeTintLight,
    onPrimaryContainer = MonochromeOnTintLight,
    // Secondary & tertiary stay strictly Monochrome Ink + Warm Paper neutral surfaces
    // so UI chrome never introduces pastel tints and BandColors own all hue meaning.
    secondary = MonochromePrimaryLight,
    onSecondary = MonochromeOnPrimaryLight,
    secondaryContainer = MonochromeTintLight,
    onSecondaryContainer = MonochromeOnTintLight,
    tertiary = WarmPaperInkMuted,
    onTertiary = WarmPaperSurface,
    tertiaryContainer = WarmPaperSurfaceSubtle,
    onTertiaryContainer = WarmPaperInkPrimary,
    background = WarmPaperCanvas,
    onBackground = WarmPaperInkPrimary,
    surface = WarmPaperSurface,
    onSurface = WarmPaperInkPrimary,
    surfaceVariant = WarmPaperSurfaceSubtle,
    onSurfaceVariant = WarmPaperInkMuted,
    surfaceContainerLowest = WarmPaperSurface,
    surfaceContainerLow = WarmPaperSurface,
    surfaceContainer = WarmPaperSurface,
    surfaceContainerHigh = WarmPaperSurfaceInteractive,
    surfaceContainerHighest = WarmPaperSurfaceSubtle,
    outline = WarmPaperBorderStrong,
    outlineVariant = WarmPaperHairline,
    error = ErrorLight,
    onError = OnErrorLight,
    errorContainer = ErrorContainerLight,
    onErrorContainer = OnErrorContainerLight,
)

private val DarkScheme = darkColorScheme(
    primary = MonochromePrimaryDark,
    onPrimary = MonochromeOnPrimaryDark,
    primaryContainer = MonochromeTintDark,
    onPrimaryContainer = MonochromeOnTintDark,
    secondary = MonochromePrimaryDark,
    onSecondary = MonochromeOnPrimaryDark,
    secondaryContainer = MonochromeTintDark,
    onSecondaryContainer = MonochromeOnTintDark,
    tertiary = ObsidianInkMuted,
    onTertiary = ObsidianCanvas,
    tertiaryContainer = ObsidianSurfaceSubtle,
    onTertiaryContainer = ObsidianInkPrimary,
    background = ObsidianCanvas,
    onBackground = ObsidianInkPrimary,
    surface = ObsidianSurface,
    onSurface = ObsidianInkPrimary,
    surfaceVariant = ObsidianSurfaceSubtle,
    onSurfaceVariant = ObsidianInkMuted,
    surfaceContainerLowest = ObsidianCanvas,
    surfaceContainerLow = ObsidianSurface,
    surfaceContainer = ObsidianSurface,
    surfaceContainerHigh = ObsidianSurfaceSubtle,
    surfaceContainerHighest = ObsidianSurfaceInteractive,
    outline = ObsidianBorderStrong,
    outlineVariant = ObsidianHairline,
    error = ErrorDark,
    onError = OnErrorDark,
    errorContainer = ErrorContainerDark,
    onErrorContainer = OnErrorContainerDark,
)

private val LightBands = BandColors(
    full = FullContainerLight,
    onFull = FullOnContainerLight,
    fullFg = FullFgLight,
    partial = PartialContainerLight,
    onPartial = PartialOnContainerLight,
    partialFg = PartialFgLight,
    absent = AbsentContainerLight,
    onAbsent = AbsentOnContainerLight,
    absentFg = AbsentFgLight,
    pending = PendingContainerLight,
    onPending = PendingOnContainerLight,
    pendingFg = PendingFgLight,
    cancelled = CancelledContainerLight,
    onCancelled = CancelledOnContainerLight,
    cancelledFg = CancelledFgLight,
    notCounted = NotCountedContainerLight,
    onNotCounted = NotCountedOnContainerLight,
    notCountedFg = NotCountedFgLight,
    none = Color.Transparent,
    onNone = WarmPaperInkMuted,
)

private val DarkBands = BandColors(
    full = FullContainerDark,
    onFull = FullOnContainerDark,
    fullFg = FullFgDark,
    partial = PartialContainerDark,
    onPartial = PartialOnContainerDark,
    partialFg = PartialFgDark,
    absent = AbsentContainerDark,
    onAbsent = AbsentOnContainerDark,
    absentFg = AbsentFgDark,
    pending = PendingContainerDark,
    onPending = PendingOnContainerDark,
    pendingFg = PendingFgDark,
    cancelled = CancelledContainerDark,
    onCancelled = CancelledOnContainerDark,
    cancelledFg = CancelledFgDark,
    notCounted = NotCountedContainerDark,
    onNotCounted = NotCountedOnContainerDark,
    notCountedFg = NotCountedFgDark,
    none = Color.Transparent,
    onNone = ObsidianInkMuted,
)

private fun isReducedMotionEnabled(context: Context): Boolean = runCatching {
    Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
    ) == 0f
}.getOrDefault(false)

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/**
 * The app's one theme.
 *
 * [darkTheme] selects between Warm Paper (light) and Obsidian Ink (dark); [dynamicColor]
 * defaults to `false` so Attendo preserves its Monochrome Ink + Semantic Status identity unless
 * explicitly opted in via Settings -> Appearance. [LocalBandColors] always resolves from
 * Attendo's contrast-verified band tables regardless of [dynamicColor].
 */
@Composable
fun AttendoTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    dynamicColor: Boolean = false,
    showDetailedExplanations: Boolean = false,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = context.findActivity()?.window ?: return@SideEffect
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = !darkTheme
                isAppearanceLightNavigationBars = !darkTheme
            }
        }
    }
    val reducedMotion = remember(context) { isReducedMotionEnabled(context) }
    val colorScheme = when {
        dynamicColor && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            if (darkTheme) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }

        darkTheme -> DarkScheme

        else -> LightScheme
    }
    CompositionLocalProvider(
        LocalBandColors provides if (darkTheme) DarkBands else LightBands,
        LocalIsDarkTheme provides darkTheme,
        LocalReducedMotion provides reducedMotion,
        LocalShowDetailedExplanations provides showDetailedExplanations,
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = AttendoTypography,
            content = content,
        )
    }
}
