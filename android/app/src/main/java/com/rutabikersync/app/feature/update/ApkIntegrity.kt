package com.rutabikersync.app.feature.update

import java.security.MessageDigest
import java.util.Locale

/**
 * Verificaciones puras del APK descargado: SHA-256 del archivo y conjunto de
 * certificados firmantes. Sin Android framework para poder probarlas en JVM.
 */
object ApkIntegrity {

    /** Compara el hex publicado por el backend con el digest calculado del archivo. */
    fun sha256Matches(expectedHex: String, actualDigest: ByteArray): Boolean {
        val expected = expectedHex.trim().lowercase(Locale.ROOT)
        if (!Regex("^[0-9a-f]{64}$").matches(expected)) return false
        val actual = actualDigest.joinToString("") { byte ->
            (byte.toInt() and 0xff).toString(16).padStart(2, '0')
        }
        return MessageDigest.isEqual(expected.toByteArray(), actual.toByteArray())
    }

    /**
     * Compara certificados como multiconjunto: el orden de `apkContentsSigners`
     * no es garantía de coincidencia entre el APK instalado y el descargado.
     */
    fun signingCertificatesMatch(installed: List<ByteArray>, downloaded: List<ByteArray>): Boolean {
        if (installed.isEmpty() || installed.size != downloaded.size) return false
        val used = BooleanArray(downloaded.size)
        for (certificate in installed) {
            val index = downloaded.indices.firstOrNull { position ->
                !used[position] && MessageDigest.isEqual(certificate, downloaded[position])
            } ?: return false
            used[index] = true
        }
        return true
    }

    /**
     * El mismo certificado podría firmar otro paquete distinto. Exigir el mismo
     * packageName evita que un aviso de esta app instale una app diferente.
     */
    fun packageMatches(installedPackage: String, downloadedPackage: String?): Boolean =
        !downloadedPackage.isNullOrBlank() && installedPackage == downloadedPackage
}
