package com.rutabikersync.app.core.ui

import android.content.Context
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Shared LRU bitmap cache + off-Main-thread downsampled decoder.
 * Eliminates repeated full-resolution `BitmapFactory.decodeByteArray` / `decodeFile`
 * calls on the Main thread during Compose recompositions.
 */
object BitmapMemoryCache {

    private const val MAX_CACHE_KB = 24 * 1024 // 24 MB cap

    private val cache: LruCache<String, ImageBitmap> = object : LruCache<String, ImageBitmap>(
        ((Runtime.getRuntime().maxMemory() / 1024L) / 8L).toInt().coerceIn(4 * 1024, MAX_CACHE_KB)
    ) {
        override fun sizeOf(key: String, value: ImageBitmap): Int {
            val bytes = value.width.toLong() * value.height.toLong() * 4L
            return (bytes / 1024L).toInt().coerceAtLeast(1)
        }
    }

    fun get(key: String): ImageBitmap? = cache.get(key)

    fun put(key: String, bitmap: ImageBitmap) {
        cache.put(key, bitmap)
    }

    fun clear() {
        cache.evictAll()
    }

    fun computeInSampleSize(rawWidth: Int, rawHeight: Int, maxDimPx: Int): Int {
        if (rawWidth <= 0 || rawHeight <= 0 || maxDimPx <= 0) return 1
        var inSampleSize = 1
        while ((rawWidth / (inSampleSize * 2)) >= maxDimPx || (rawHeight / (inSampleSize * 2)) >= maxDimPx) {
            inSampleSize *= 2
        }
        return inSampleSize
    }

    private fun decodeBytesSampled(bytes: ByteArray, maxDimPx: Int): ImageBitmap? {
        if (bytes.isEmpty()) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val decodeOpts = BitmapFactory.Options().apply {
            inSampleSize = computeInSampleSize(bounds.outWidth, bounds.outHeight, maxDimPx)
        }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)?.asImageBitmap()
    }

    private fun cacheKeyForBase64(rawBase64: String, maxDimPx: Int): String =
        "b64:${rawBase64.length}:${rawBase64.hashCode()}:$maxDimPx"

    private fun stripDataUriPrefix(raw: String): String =
        if (raw.contains(",")) raw.substringAfter(",") else raw

    suspend fun decodeBase64Async(rawBase64: String?, maxDimPx: Int = 256): ImageBitmap? {
        if (rawBase64.isNullOrBlank()) return null
        val key = cacheKeyForBase64(rawBase64, maxDimPx)
        get(key)?.let { return it }
        return withContext(Dispatchers.Default) {
            runCatching {
                val cleaned = stripDataUriPrefix(rawBase64)
                val bytes = Base64.decode(cleaned, Base64.DEFAULT)
                decodeBytesSampled(bytes, maxDimPx)?.also { put(key, it) }
            }.getOrNull()
        }
    }

    suspend fun decodeSourceAsync(
        context: Context,
        source: String?,
        maxDimPx: Int = 256
    ): ImageBitmap? {
        if (source.isNullOrBlank()) return null
        if (source.startsWith("data:image", ignoreCase = true)) {
            return decodeBase64Async(source, maxDimPx)
        }
        val key = "src:$source:$maxDimPx"
        get(key)?.let { return it }
        return withContext(Dispatchers.IO) {
            runCatching {
                val file = File(source)
                val bytes = when {
                    file.exists() -> file.readBytes()
                    source.startsWith("content://") || source.startsWith("file://") ->
                        context.contentResolver.openInputStream(Uri.parse(source))?.use { it.readBytes() }
                    else -> Base64.decode(stripDataUriPrefix(source), Base64.DEFAULT)
                } ?: return@runCatching null
                decodeBytesSampled(bytes, maxDimPx)?.also { put(key, it) }
            }.getOrNull()
        }
    }
}

@Composable
fun rememberCachedBase64Bitmap(
    base64: String?,
    maxDimPx: Int = 256
): ImageBitmap? {
    val initial = base64?.takeIf { it.isNotBlank() }?.let {
        BitmapMemoryCache.get("b64:${it.length}:${it.hashCode()}:$maxDimPx")
    }
    val state by produceState(initialValue = initial, key1 = base64, key2 = maxDimPx) {
        value = BitmapMemoryCache.decodeBase64Async(base64, maxDimPx)
    }
    return state
}

@Composable
fun rememberCachedImageSource(
    source: String?,
    maxDimPx: Int = 256
): ImageBitmap? {
    val context = LocalContext.current
    val initial = source?.takeIf { it.isNotBlank() }?.let {
        if (it.startsWith("data:image", ignoreCase = true)) {
            BitmapMemoryCache.get("b64:${it.length}:${it.hashCode()}:$maxDimPx")
        } else {
            BitmapMemoryCache.get("src:$it:$maxDimPx")
        }
    }
    val state by produceState(initialValue = initial, key1 = source, key2 = maxDimPx) {
        value = BitmapMemoryCache.decodeSourceAsync(context, source, maxDimPx)
    }
    return state
}
