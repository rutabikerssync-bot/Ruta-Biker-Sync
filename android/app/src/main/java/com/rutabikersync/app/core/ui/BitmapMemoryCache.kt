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
import com.rutabikersync.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Shared LRU bitmap cache + off-Main-thread downsampled decoder.
 * Eliminates repeated full-resolution `BitmapFactory.decodeByteArray` / `decodeFile`
 * calls on the Main thread during Compose recompositions.
 */
object BitmapMemoryCache {

    private const val MAX_CACHE_KB = 24 * 1024 // 24 MB cap
    private const val DISK_CACHE_DIR_NAME = "club_logos"
    private const val MAX_DISK_CACHE_BYTES = 50L * 1024L * 1024L // 50 MB
    private const val DISK_CACHE_TTL_MS = 7L * 24L * 60L * 60L * 1000L // 7 días
    private const val MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024 // 5 MB
    private const val CONNECT_TIMEOUT_MS = 5_000
    private const val READ_TIMEOUT_MS = 10_000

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

    internal fun isAllowedRemoteLogoUrl(
        source: String,
        allowDebugLoopback: Boolean = BuildConfig.DEBUG
    ): Boolean {
        val parsed = runCatching { URL(source.trim()) }.getOrNull() ?: return false
        return when (parsed.protocol.lowercase()) {
            "https" -> parsed.host.isNotBlank()
            "http" -> allowDebugLoopback &&
                (parsed.host.equals("127.0.0.1", ignoreCase = true) ||
                    parsed.host.equals("localhost", ignoreCase = true))
            else -> false
        }
    }

    private fun sha256Hex(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun downloadImageBytes(url: String): ByteArray? {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                instanceFollowRedirects = true
                setRequestProperty("Accept", "image/webp,image/png,image/jpeg,*/*;q=0.5")
            }
            if (conn.responseCode !in 200..299) return null
            val contentType = conn.contentType?.substringBefore(';')?.trim()?.lowercase().orEmpty()
            if (!contentType.startsWith("image/") || contentType == "image/svg+xml") return null
            val declaredLen = conn.contentLengthLong
            if (declaredLen > MAX_DOWNLOAD_BYTES) return null

            conn.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val buf = ByteArray(8 * 1024)
                var total = 0
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    total += read
                    if (total > MAX_DOWNLOAD_BYTES) return null
                    out.write(buf, 0, read)
                }
                out.toByteArray().takeIf { it.isNotEmpty() }
            }
        } catch (_: Exception) {
            null
        } finally {
            conn?.disconnect()
        }
    }

    private fun trimDiskCacheIfNeeded(dir: File, maxBytes: Long) {
        val files = dir.listFiles()?.filter { it.isFile } ?: return
        var total = files.sumOf { it.length() }
        if (total <= maxBytes) return
        for (f in files.sortedBy { it.lastModified() }) {
            if (total <= maxBytes) break
            val len = f.length()
            if (f.delete()) {
                total -= len
            }
        }
    }

    internal fun fetchRemoteImageBytesWithDiskCache(
        url: String,
        diskCacheDir: File?,
        nowMs: Long = System.currentTimeMillis(),
        allowDebugLoopback: Boolean = BuildConfig.DEBUG
    ): ByteArray? {
        if (!isAllowedRemoteLogoUrl(url, allowDebugLoopback)) return null
        val cacheFile = diskCacheDir?.let { File(it, "${sha256Hex(url)}.img") }

        if (cacheFile != null) {
            val cached = runCatching {
                if (cacheFile.isFile && (nowMs - cacheFile.lastModified()) <= DISK_CACHE_TTL_MS) {
                    cacheFile.readBytes().takeIf { it.isNotEmpty() && it.size <= MAX_DOWNLOAD_BYTES }
                } else {
                    null
                }
            }.getOrNull()
            if (cached != null) return cached
        }

        val downloaded = downloadImageBytes(url) ?: return null

        if (cacheFile != null) {
            runCatching {
                val parentDir = cacheFile.parentFile
                if (parentDir != null) {
                    if (!parentDir.exists()) parentDir.mkdirs()
                    if (parentDir.isDirectory) {
                        cacheFile.writeBytes(downloaded)
                        cacheFile.setLastModified(nowMs)
                        trimDiskCacheIfNeeded(parentDir, MAX_DISK_CACHE_BYTES)
                    }
                }
            }
        }
        return downloaded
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
                    source.startsWith("https://", ignoreCase = true) ||
                        source.startsWith("http://", ignoreCase = true) ->
                        fetchRemoteImageBytesWithDiskCache(
                            url = source,
                            diskCacheDir = File(context.cacheDir, DISK_CACHE_DIR_NAME)
                        )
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
