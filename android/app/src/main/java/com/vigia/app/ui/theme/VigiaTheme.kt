package com.vigia.app.ui.theme

import android.app.Activity
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat

@Immutable
data class VigiaExtendedColors(
    val ink: Color,
    val secondary: Color,
    val muted: Color,
    val line: Color,
    val paper: Color,
    val surface: Color,
    val raised: Color,
    val navBar: Color,
    val accent: Color,
    val accentFill: Color,
    val accentWash: Color,
    val green: Color,
    val greenWash: Color,
    val warning: Color,
    val warningWash: Color,
    val error: Color,
    val errorLine: Color,
)

private val VigiaLightExtended = VigiaExtendedColors(
    ink = Color(0xFF20201E),
    secondary = Color(0xFF4F504C),
    muted = Color(0xFF666761),
    line = Color(0xFFDEDED8),
    paper = Color(0xFFFFFFFF),
    surface = Color(0xFFF4F3EF),
    raised = Color(0xFFEDEDE9),
    navBar = Color(0xFFEBEAE5),
    accent = Color(0xFFA73E19),
    accentFill = Color(0xFFA73E19),
    accentWash = Color(0xFFF8ECE5),
    green = Color(0xFF235E43),
    greenWash = Color(0xFFE9F3EC),
    warning = Color(0xFF80521D),
    warningWash = Color(0xFFFAF0DF),
    error = Color(0xFFA13232),
    errorLine = Color(0xFFE2CBAE),
)

private val VigiaDarkExtended = VigiaExtendedColors(
    ink = Color(0xFFF0EFE8),
    secondary = Color(0xFFD4D3C9),
    muted = Color(0xFFAEAFA5),
    line = Color(0xFF41423B),
    paper = Color(0xFF242521),
    surface = Color(0xFF191A18),
    raised = Color(0xFF30312B),
    navBar = Color(0xFF20211E),
    accent = Color(0xFFFFB18A),
    accentFill = Color(0xFFA73E19),
    accentWash = Color(0xFF402D24),
    green = Color(0xFF9BD8B0),
    greenWash = Color(0xFF23392D),
    warning = Color(0xFFF2C487),
    warningWash = Color(0xFF3B3020),
    error = Color(0xFFFF9D95),
    errorLine = Color(0xFF886047),
)

private val VigiaLightColorScheme = lightColorScheme(
    primary = VigiaLightExtended.accentFill,
    onPrimary = Color.White,
    primaryContainer = VigiaLightExtended.accentWash,
    onPrimaryContainer = VigiaLightExtended.accent,
    secondary = VigiaLightExtended.green,
    onSecondary = Color.White,
    secondaryContainer = VigiaLightExtended.greenWash,
    onSecondaryContainer = VigiaLightExtended.green,
    background = VigiaLightExtended.surface,
    onBackground = VigiaLightExtended.ink,
    surface = VigiaLightExtended.paper,
    onSurface = VigiaLightExtended.ink,
    surfaceVariant = VigiaLightExtended.raised,
    onSurfaceVariant = VigiaLightExtended.secondary,
    outline = VigiaLightExtended.line,
    outlineVariant = VigiaLightExtended.line,
    error = VigiaLightExtended.error,
    onError = Color.White,
    errorContainer = VigiaLightExtended.warningWash,
    onErrorContainer = VigiaLightExtended.error,
)

private val VigiaDarkColorScheme = darkColorScheme(
    primary = VigiaDarkExtended.accentFill,
    onPrimary = Color.White,
    primaryContainer = VigiaDarkExtended.accentWash,
    onPrimaryContainer = VigiaDarkExtended.accent,
    secondary = VigiaDarkExtended.green,
    onSecondary = Color(0xFF122319),
    secondaryContainer = VigiaDarkExtended.greenWash,
    onSecondaryContainer = VigiaDarkExtended.green,
    background = VigiaDarkExtended.surface,
    onBackground = VigiaDarkExtended.ink,
    surface = VigiaDarkExtended.paper,
    onSurface = VigiaDarkExtended.ink,
    surfaceVariant = VigiaDarkExtended.raised,
    onSurfaceVariant = VigiaDarkExtended.secondary,
    outline = VigiaDarkExtended.line,
    outlineVariant = VigiaDarkExtended.line,
    error = VigiaDarkExtended.error,
    onError = Color(0xFF3B1212),
    errorContainer = VigiaDarkExtended.warningWash,
    onErrorContainer = VigiaDarkExtended.error,
)

private val VigiaShapes = Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(8.dp),
    medium = RoundedCornerShape(12.dp),
    large = RoundedCornerShape(14.dp),
)

val LocalVigiaColors = staticCompositionLocalOf { VigiaLightExtended }

object VigiaThemeColors {
    val current: VigiaExtendedColors
        @Composable get() = LocalVigiaColors.current
}

@Composable
fun VigiaTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    val extended = if (darkTheme) VigiaDarkExtended else VigiaLightExtended
    val colorScheme = if (darkTheme) VigiaDarkColorScheme else VigiaLightColorScheme

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = (view.context as? Activity)?.window
            if (window != null) {
                @Suppress("DEPRECATION")
                window.statusBarColor = extended.surface.toArgb()
                @Suppress("DEPRECATION")
                window.navigationBarColor = extended.navBar.toArgb()
                val controller = WindowCompat.getInsetsController(window, view)
                controller.isAppearanceLightStatusBars = !darkTheme
                controller.isAppearanceLightNavigationBars = !darkTheme
            }
        }
    }

    CompositionLocalProvider(LocalVigiaColors provides extended) {
        MaterialTheme(
            colorScheme = colorScheme,
            shapes = VigiaShapes,
            content = content,
        )
    }
}

@Composable
fun VigiaCard(
    modifier: Modifier = Modifier,
    containerColor: Color = VigiaThemeColors.current.paper,
    borderColor: Color = VigiaThemeColors.current.line,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(
        modifier = modifier,
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = containerColor),
        border = BorderStroke(1.dp, borderColor),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp), content = content)
    }
}

@Composable
fun VigiaPill(
    text: String,
    backgroundColor: Color,
    contentColor: Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = RoundedCornerShape(999.dp),
        color = backgroundColor,
    ) {
        Text(
            text = text,
            color = contentColor,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}
