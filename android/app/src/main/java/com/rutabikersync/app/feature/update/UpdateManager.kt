package com.rutabikersync.app.feature.update

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.SystemClock
import android.util.Log
import androidx.core.content.FileProvider
import com.rutabikersync.app.core.network.ClubApiClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

/**
 * Descarga sideload del APK con `DownloadManager`. Solo instala si el SHA-256
 * publicado y el certificado firmante coinciden con la app instalada.
 * Logs sin rutas ni URLs: no filtrar metadatos del dispositivo.
 */
class UpdateManager(private val context: Context) {

    companion object {
        private const val TAG = "RBS_Update"
        private const val DOWNLOAD_NAME = "rbs-update.apk"
        private const val VERIFIED_NAME = "ruta-biker-sync.apk"
        private const val DOWNLOAD_TIMEOUT_MS = 3 * 60 * 1_000L
    }

    suspend fun downloadVerifyAndInstall(update: AppUpdateResponse): Boolean = withContext(Dispatchers.IO) {
        if (!UpdatePromptPolicy.hasPublishedRelease(update)) {
            Log.w(TAG, "Sin release publicada: no se descarga ni se instala")
            return@withContext false
        }

        // ClubApiClient conoce el BASE_URL: la ruta del JSON nunca se usa como URL absoluta.
        val downloadUrl = ClubApiClient.getInstance().resolveAppUpdateUrl(update.apkUrl)
        if (downloadUrl == null) {
            Log.w(TAG, "Ruta de actualización fuera del origen permitido")
            return@withContext false
        }

        val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as? DownloadManager
            ?: return@withContext false
        val downloadName = "rbs-update-${update.versionCode}.apk"
        val source = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), downloadName)
        val request = DownloadManager.Request(Uri.parse(downloadUrl))
            .setTitle("Actualizando Ruta Biker Sync")
            .setDescription("Descargando versión ${update.versionName}")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
            .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, downloadName)

        // DownloadManager falla con ERROR_FILE_ALREADY_EXISTS si el destino ya existe
        // (típico al repetir una actualización). Se borra antes de encolar.
        source.delete()
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_NAME).delete()

        val downloadId = try {
            manager.enqueue(request)
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo iniciar la descarga: ${e.message}")
            return@withContext false
        }
        if (!waitForDownload(manager, downloadId)) {
            Log.w(TAG, "Descarga de actualización no completada")
            return@withContext false
        }

        // DownloadManager escribe en almacenamiento externo propio; FileProvider sirve el APK
        // verificado desde cacheDir/downloads (entrada `downloads` en file_paths.xml).
        val cacheDir = File(context.cacheDir, "downloads")
        if (!cacheDir.exists() && !cacheDir.mkdirs()) {
            Log.w(TAG, "No se pudo preparar el directorio de verificación")
            return@withContext false
        }
        val verified = File(cacheDir, VERIFIED_NAME)
        try {
            source.copyTo(verified, overwrite = true)
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo copiar el APK descargado: ${e.message}")
            return@withContext false
        }

        val hashOk = try {
            ApkIntegrity.sha256Matches(update.sha256, sha256Of(verified))
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo calcular el SHA-256 del APK: ${e.message}")
            false
        }
        if (!hashOk) {
            verified.delete()
            Log.w(TAG, "SHA-256 del APK no coincide; instalación cancelada")
            return@withContext false
        }

        val signingOk = try {
            signingMatches(verified)
        } catch (e: Exception) {
            Log.w(TAG, "No se pudieron leer los certificados del APK: ${e.message}")
            false
        }
        if (!signingOk) {
            verified.delete()
            Log.w(TAG, "Firma del APK distinta a la app instalada; instalación cancelada")
            return@withContext false
        }

        val uri = try {
            FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", verified)
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo compartir el APK verificado: ${e.message}")
            return@withContext false
        }
        val intent = Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
            data = uri
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return@withContext try {
            context.startActivity(intent)
            true
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo abrir el instalador del sistema: ${e.message}")
            false
        }
    }

    private suspend fun waitForDownload(manager: DownloadManager, downloadId: Long): Boolean {
        val deadline = SystemClock.elapsedRealtime() + DOWNLOAD_TIMEOUT_MS
        while (SystemClock.elapsedRealtime() < deadline) {
            val status = manager.query(DownloadManager.Query().setFilterById(downloadId))?.use { cursor ->
                if (cursor.moveToFirst()) {
                    cursor.getInt(cursor.getColumnIndex(DownloadManager.COLUMN_STATUS))
                } else {
                    null
                }
            } ?: return false

            when (status) {
                DownloadManager.STATUS_SUCCESSFUL -> return true
                DownloadManager.STATUS_FAILED -> return false
                // PAUSED puede reanudarse por red: se mantiene la espera hasta el timeout.
            }
            delay(300)
        }
        return false
    }

    private fun sha256Of(file: File): ByteArray {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(8 * 1024)
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest()
    }

    @Suppress("DEPRECATION")
    private fun signingMatches(apk: File): Boolean {
        val packageManager = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        val installedInfo = packageManager.getPackageInfo(context.packageName, flags)
        val archiveInfo = packageManager.getPackageArchiveInfo(apk.absolutePath, flags)

        // Un mismo certificado puede firmar otro paquete: exigir también el mismo ID.
        if (!ApkIntegrity.packageMatches(context.packageName, archiveInfo?.packageName)) return false

        val installed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            installedInfo.signingInfo?.apkContentsSigners?.map { it.toByteArray() }
        } else {
            installedInfo.signatures?.map { it.toByteArray() }
        }
        val downloaded = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            archiveInfo?.signingInfo?.apkContentsSigners?.map { it.toByteArray() }
        } else {
            archiveInfo?.signatures?.map { it.toByteArray() }
        }
        if (installed.isNullOrEmpty() || downloaded.isNullOrEmpty()) return false
        return ApkIntegrity.signingCertificatesMatch(installed, downloaded)
    }
}
