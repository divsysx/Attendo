package com.attendo.ui.theme

import androidx.compose.ui.graphics.Color

// ---- Light Mode — "Warm Paper" ---------------------------------------------
// Grouped tonal calm: cards float on Warm Paper (#F2F0EA) via pure white surfaces
// (#FFFFFF) rather than outer border cages. Monochrome Ink (#121417) owns all
// interactive UI chrome while BandColors are reserved strictly for domain status meaning.

internal val WarmPaperCanvas = Color(0xFFF2F0EA)
internal val WarmPaperSurface = Color(0xFFFFFFFF)
internal val WarmPaperSurfaceSubtle = Color(0xFFE4E0D6)
internal val WarmPaperSurfaceInteractive = Color(0xFFEAE7DF)
internal val WarmPaperInkPrimary = Color(0xFF121417)
internal val WarmPaperInkMuted = Color(0xFF474D56)
internal val WarmPaperHairline = Color(0xFFD3CFC5)
internal val WarmPaperBorderStrong = Color(0xFF5D636D)

internal val MonochromePrimaryLight = Color(0xFF121417)
internal val MonochromeOnPrimaryLight = Color(0xFFFFFFFF)
internal val MonochromeTintLight = Color(0xFFDFDCD2)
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

internal val FullContainerLight = Color(0xFFB9EAD3)
internal val FullOnContainerLight = Color(0xFF06432D)
internal val FullFgLight = Color(0xFF065D3C)

internal val FullContainerDark = Color(0xFF102E1D)
internal val FullOnContainerDark = Color(0xFF6EE7A0)
internal val FullFgDark = Color(0xFF5CE092)

internal val PartialContainerLight = Color(0xFFFFDC9F)
internal val PartialOnContainerLight = Color(0xFF653200)
internal val PartialFgLight = Color(0xFF794000)

internal val PartialContainerDark = Color(0xFF362205)
internal val PartialOnContainerDark = Color(0xFFFCD37D)
internal val PartialFgDark = Color(0xFFFBBF49)

internal val AbsentContainerLight = Color(0xFFFFC9D2)
internal val AbsentOnContainerLight = Color(0xFF850E32)
internal val AbsentFgLight = Color(0xFFA21337)

internal val AbsentContainerDark = Color(0xFF3B1215)
internal val AbsentOnContainerDark = Color(0xFFFCA5A5)
internal val AbsentFgDark = Color(0xFFF87171)

internal val PendingContainerLight = Color(0xFFC4D9FF)
internal val PendingOnContainerLight = Color(0xFF143685)
internal val PendingFgLight = Color(0xFF1645AC)

internal val PendingContainerDark = Color(0xFF132544)
internal val PendingOnContainerDark = Color(0xFF93C5FD)
internal val PendingFgDark = Color(0xFF7DB4FC)

internal val CancelledContainerLight = Color(0xFFD6DBE3)
internal val CancelledOnContainerLight = Color(0xFF303945)
internal val CancelledFgLight = Color(0xFF474D56)

internal val CancelledContainerDark = Color(0xFF22262E)
internal val CancelledOnContainerDark = Color(0xFFB0B7C3)
internal val CancelledFgDark = Color(0xFF9AA1AC)

internal val NotCountedContainerLight = Color(0xFFE4E0D6)
internal val NotCountedOnContainerLight = Color(0xFF424B58)
internal val NotCountedFgLight = Color(0xFF474D56)

internal val NotCountedContainerDark = Color(0xFF1B1F26)
internal val NotCountedOnContainerDark = Color(0xFF9AA1AC)
internal val NotCountedFgDark = Color(0xFF8E95A0)
