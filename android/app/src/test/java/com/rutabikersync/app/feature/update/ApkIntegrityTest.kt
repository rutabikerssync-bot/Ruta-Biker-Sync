package com.rutabikersync.app.feature.update

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.MessageDigest

/** Validación JVM de hash y firma, sin depender de Android. */
class ApkIntegrityTest {

    @Test
    fun `sha256 acepta minusculas y mayusculas y rechaza hash distinto`() {
        val digest = MessageDigest.getInstance("SHA-256").digest("ruta-biker-sync".toByteArray())
        val expected = digest.joinToString("") { (it.toInt() and 0xff).toString(16).padStart(2, '0') }

        val wrong = if (expected.first() == '0') "1" + expected.drop(1) else "0" + expected.drop(1)
        assertTrue(ApkIntegrity.sha256Matches(expected, digest))
        assertTrue(ApkIntegrity.sha256Matches(expected.uppercase(), digest))
        assertFalse(ApkIntegrity.sha256Matches(wrong, digest))
        assertFalse(ApkIntegrity.sha256Matches("", digest))
        assertFalse(ApkIntegrity.sha256Matches("z".repeat(64), digest))
    }

    @Test
    fun `firma compara certificados por contenido y orden no importa`() {
        val certA = byteArrayOf(1, 2, 3)
        val certB = byteArrayOf(9, 8, 7)

        assertTrue(ApkIntegrity.signingCertificatesMatch(listOf(certA, certB), listOf(certA, certB)))
        assertTrue(ApkIntegrity.signingCertificatesMatch(listOf(certA, certB), listOf(certB, certA)))
        assertFalse(
            ApkIntegrity.signingCertificatesMatch(
                listOf(certA, certB),
                listOf(certA, byteArrayOf(4, 5, 6))
            )
        )
        assertFalse(ApkIntegrity.signingCertificatesMatch(emptyList(), listOf(certA)))
        assertFalse(ApkIntegrity.signingCertificatesMatch(listOf(certA), listOf(certA, certB)))
    }

    @Test
    fun `firma con certificados duplicados no da falsos positivos`() {
        val certA = byteArrayOf(1, 2, 3)
        val certB = byteArrayOf(9, 8, 7)

        assertTrue(ApkIntegrity.signingCertificatesMatch(listOf(certA, certA), listOf(certA, certA)))
        assertFalse(ApkIntegrity.signingCertificatesMatch(listOf(certA, certA), listOf(certA, certB)))
    }

    @Test
    fun `el mismo certificado no permite instalar otro paquete`() {
        val installed = "com.rutabikersync.app"
        assertTrue(ApkIntegrity.packageMatches(installed, installed))
        assertFalse(ApkIntegrity.packageMatches(installed, "com.otra.app"))
        assertFalse(ApkIntegrity.packageMatches(installed, null))
        assertFalse(ApkIntegrity.packageMatches(installed, ""))
    }
}
