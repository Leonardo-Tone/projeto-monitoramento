package com.vigia.app.ui.components

import android.content.Context
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import java.util.Collections

private val ThumbShape = RoundedCornerShape(8.dp)

private object ThumbnailMemoryCache {
    val cache = object : LruCache<String, ImageBitmap>(10 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap): Int {
            return (value.width * value.height * 4).coerceAtLeast(1024)
        }
    }
    private val failedUrls = Collections.synchronizedSet(HashSet<String>())

    suspend fun load(context: Context, url: String): ImageBitmap? {
        if (!url.startsWith("https://") || failedUrls.contains(url)) return null
        cache.get(url)?.let { return it }
        return withContext(Dispatchers.IO) {
            runCatching {
                val req = Request.Builder().url(url).get().build()
                HttpClients.apiClient(context).newCall(req).execute().use { res ->
                    if (!res.isSuccessful) {
                        failedUrls.add(url)
                        return@use null
                    }
                    val bytes = res.body?.bytes() ?: return@use null
                    if (bytes.isEmpty() || bytes.size > 4 * 1024 * 1024) {
                        failedUrls.add(url)
                        return@use null
                    }

                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                    var sample = 1
                    while (bounds.outWidth / sample > 200 || bounds.outHeight / sample > 200) {
                        sample *= 2
                    }
                    val decodeOpts = BitmapFactory.Options().apply {
                        inSampleSize = sample
                        inPreferredConfig = android.graphics.Bitmap.Config.RGB_565
                    }
                    val rawBmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)
                    if (rawBmp != null) {
                        // Faz upload prévio para textura da GPU ainda na thread de IO!
                        rawBmp.prepareToDraw()
                        val imgBmp = rawBmp.asImageBitmap()
                        cache.put(url, imgBmp)
                        imgBmp
                    } else {
                        failedUrls.add(url)
                        null
                    }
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

    val loaded = bitmap
    if (loaded != null) {
        Box(
            modifier = modifier
                .size(size)
                .clip(ThumbShape)
                .background(Color.White, ThumbShape)
                .border(1.dp, colors.line, ThumbShape),
        ) {
            Image(
                bitmap = loaded,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
        }
    } else {
        Box(
            modifier = modifier
                .size(size)
                .background(if (isAmazon) Color(0xFF232F3E) else Color(0xFFFFE600), ThumbShape)
                .border(1.dp, colors.line, ThumbShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                text = if (isAmazon) "a" else "m",
                color = if (isAmazon) Color(0xFFFF9900) else Color(0xFF2D3277),
                fontWeight = FontWeight.ExtraBold,
                style = MaterialTheme.typography.titleMedium,
            )
        }
    }
}
