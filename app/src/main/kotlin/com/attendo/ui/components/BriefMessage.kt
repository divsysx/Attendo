package com.attendo.ui.components

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Snackbar
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalAccessibilityManager
import kotlinx.coroutines.delay

/** Short feedback only. Keep decisions and recovery actions in their own screens. */
@Composable
internal fun BriefMessage(message: String, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    val dismiss by rememberUpdatedState(onDismiss)
    val accessibility = LocalAccessibilityManager.current
    LaunchedEffect(message) {
        val timeout = accessibility?.calculateRecommendedTimeoutMillis(
            originalTimeoutMillis = 1_400L, containsText = true, containsControls = true,
        ) ?: 1_400L
        delay(timeout)
        dismiss()
    }
    Snackbar(
        modifier = modifier,
        dismissAction = {
            IconButton(onClick = onDismiss) {
                Icon(Icons.Filled.Close, contentDescription = "Dismiss notification")
            }
        },
    ) { Text(message) }
}
