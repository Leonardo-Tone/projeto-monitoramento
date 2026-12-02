package com.vigia.app.ui.components

import android.content.Context
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vigia.app.data.HttpClients
import com.vigia.app.ui.theme.VigiaThemeColors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request

private object ThumbnailMemoryCache {
    // 8 MB de cache Lru em RAM para miniaturas já decodificadas
    val cache = object : LruCache<String, ImageBitmap>(8 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap): Int {
            return (value.width * value.height * 4).coerceAtLeast(1024)
        }
    }

    suspend fun load(context: Context, url: String): ImageBitmap? {
        if (!url.startsWith("https://")) return null
        cache.get(url)?.let { return it }
        return withContext(Dispatchers.IO) {
            runCatching {
                val req = Request.Builder().url(url).get().build()
                HttpClients.apiClient(context).newCall(req).execute().use { res ->
                    if (!res.isSuccessful) return@use null
                    val bytes = res.body?.bytes() ?: return@use null
                    if (bytes.isEmpty() || bytes.size > 4 * 1024 * 1024) return@use null

                    // Calcula inSampleSize para decodificar direto em ~160px (economiza 90% de RAM e GPU)
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                    var sample = 1
                    while (bounds.outWidth / sample > 240 || bounds.outHeight / sample > 240) {
                        sample *= 2
                    }
                    val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sample }
                    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
                        ?.asImageBitmap()
                    if (bmp != null) {
                        cache.put(url, bmp)
                    }
                    bmp
                }
            }.getOrNull()
        }
    }
}

@Composable
fun ProductThumbnail(
    imageUrl: String?,
    store: String,
    size: Dp = 52.dp,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val colors = VigiaThemeColors.current
    val isAmazon = store == "amazon"
    val cleanUrl = imageUrl?.trim()?.takeIf { it.startsWith("https://") }

    var bitmap by remember(cleanUrl) {
        mutableStateOf(cleanUrl?.let { ThumbnailMemoryCache.cache.get(it) })
    }

    LaunchedEffect(cleanUrl) {
        if (cleanUrl != null && bitmap == null) {
            bitmap = ThumbnailMemoryCache.load(context, cleanUrl)
        }
    }

    Surface(
        modifier = modifier.size(size),
        shape = RoundedCornerShape(8.dp),
        color = Color.White,
        border = BorderStroke(1.dp, colors.line),
    ) {
        Crossfade(
            targetState = bitmap,
            animationSpec = tween(durationMillis = 180),
            label = "product_thumb",
        ) { loaded ->
            if (loaded != null) {
                Image(
                    bitmap = loaded,
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.fillMaxSize(),
                )
            } else {
                Surface(
                    color = if (isAmazon) Color(0xFF232F3E) else Color(0xFFFFE600),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text(
                            text = if (isAmazon) "a" else "m",
                            color = if (isAmazon) Color(0xFFFF9900) else Color(0xFF2D3277),
                            fontWeight = FontWeight.ExtraBold,
                            style = MaterialTheme.typography.titleMedium,
                        )
                    }
                }
            }
        }
    }
}
