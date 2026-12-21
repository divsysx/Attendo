package com.attendo.ui.theme

import androidx.compose.ui.graphics.Color

// ---- Light Mode — "Warm Paper" ---------------------------------------------
// Grouped tonal calm: cards float on Warm Paper (#F7F6F2) via pure white surfaces
// (#FFFFFF) rather than outer border cages. Monochrome Ink (#121417) owns all
// interactive UI chrome while BandColors are reserved strictly for domain status meaning.

internal val WarmPaperCanvas = Color(0xFFF7F6F2)
internal val WarmPaperSurface = Color(0xFFFFFFFF)
internal val WarmPaperSurfaceSubtle = Color(0xFFEFECE5)
internal val WarmPaperSurfaceInteractive = Color(0xFFF2F0E9)
internal val WarmPaperInkPrimary = Color(0xFF121417)
internal val WarmPaperInkMuted = Color(0xFF5C626B)
internal val WarmPaperHairline = Color(0xFFE3E1DA)
internal val WarmPaperBorderStrong = Color(0xFF767B84)

internal val MonochromePrimaryLight = Color(0xFF121417)
internal val MonochromeOnPrimaryLight = Color(0xFFFFFFFF)
internal val MonochromeTintLight = Color(0xFFE8E6DF)
internal val MonochromeOnTintLight = Color(0xFF121417)

internal val ErrorLight = Color(0xFFB42318)
internal val OnErrorLight = Color(0xFFFFFFFF)
internal val ErrorContainerLight = Color(0xFFFEE4E2)
internal val OnErrorContainerLight = Color(0xFF7A1C15)

// ---- Dark Mode — "Obsidian Ink" --------------------------------------------

internal val ObsidianCanvas = Color(0xFF0B0D10)
internal val ObsidianSurface = Color(0xFF13161B)
internal val ObsidianSurfaceSubtle = Color(0xFF1A1E25)
internal val ObsidianSurfaceInteractive = Color(0xFF1E232B)
internal val ObsidianInkPrimary = Color(0xFFF2F4F7)
internal val ObsidianInkMuted = Color(0xFF8E95A0)
internal val ObsidianHairline = Color(0xFF22262E)
internal val ObsidianEdgeHighlight = Color(0x0FFFFFFF) // rgba(255,255,255,0.06)
internal val ObsidianBorderStrong = Color(0xFF68707D)

internal val MonochromePrimaryDark = Color(0xFFF2F4F7)
internal val MonochromeOnPrimaryDark = Color(0xFF0B0D10)
internal val MonochromeTintDark = Color(0xFF1F242D)
internal val MonochromeOnTintDark = Color(0xFFF2F4F7)

internal val ErrorDark = Color(0xFFF87171)
internal val OnErrorDark = Color(0xFF450A0A)
internal val ErrorContainerDark = Color(0xFF3B1215)
internal val OnErrorContainerDark = Color(0xFFFECACA)

// ---- Attendance Bands (WCAG 2.2 AA verified, immune to Dynamic Color) ------
// Each DayMark defines a container/onContainer pair for pills & calendar cells,
// plus fgOnSurface for gauges and status text drawn directly on canvas/surface.

internal val FullContainerLight = Color(0xFFDCFCE7)
internal val FullOnContainerLight = Color(0xFF14532D)
internal val FullFgLight = Color(0xFF156335)

internal val FullContainerDark = Color(0xFF102E1D)
internal val FullOnContainerDark = Color(0xFF6EE7A0)
internal val FullFgDark = Color(0xFF5CE092)

internal val PartialContainerLight = Color(0xFFFEF0D5)
internal val PartialOnContainerLight = Color(0xFF7C3E00)
internal val PartialFgLight = Color(0xFF8A4600)

internal val PartialContainerDark = Color(0xFF362205)
internal val PartialOnContainerDark = Color(0xFFFCD37D)
internal val PartialFgDark = Color(0xFFFBBF49)

internal val AbsentContainerLight = Color(0xFFFEE2E2)
internal val AbsentOnContainerLight = Color(0xFF991B1B)
internal val AbsentFgLight = Color(0xFFB42318)

internal val AbsentContainerDark = Color(0xFF3B1215)
internal val AbsentOnContainerDark = Color(0xFFFCA5A5)
internal val AbsentFgDark = Color(0xFFF87171)

internal val PendingContainerLight = Color(0xFFDBEAFE)
internal val PendingOnContainerLight = Color(0xFF1E40AF)
internal val PendingFgLight = Color(0xFF1D4ED8)

internal val PendingContainerDark = Color(0xFF132544)
internal val PendingOnContainerDark = Color(0xFF93C5FD)
internal val PendingFgDark = Color(0xFF7DB4FC)

internal val CancelledContainerLight = Color(0xFFECEAE3)
internal val CancelledOnContainerLight = Color(0xFF47505B)
internal val CancelledFgLight = Color(0xFF5C626B)

internal val CancelledContainerDark = Color(0xFF22262E)
internal val CancelledOnContainerDark = Color(0xFFB0B7C3)
internal val CancelledFgDark = Color(0xFF9AA1AC)

internal val NotCountedContainerLight = Color(0xFFE5E3DC)
internal val NotCountedOnContainerLight = Color(0xFF555961)
internal val NotCountedFgLight = Color(0xFF5C626B)

internal val NotCountedContainerDark = Color(0xFF1B1F26)
internal val NotCountedOnContainerDark = Color(0xFF9AA1AC)
internal val NotCountedFgDark = Color(0xFF8E95A0)
