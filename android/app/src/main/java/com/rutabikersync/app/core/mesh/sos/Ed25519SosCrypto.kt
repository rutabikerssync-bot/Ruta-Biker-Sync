package com.rutabikersync.app.core.mesh.sos

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.google.crypto.tink.subtle.Ed25519Sign
import com.google.crypto.tink.subtle.Ed25519Verify
import java.security.GeneralSecurityException
import java.security.KeyPair
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Portable Ed25519 PublicKey wrapper encoding standard 44-byte X.509 SPKI DER
 * (works identically on Android API 26-36 where JCA lacks Ed25519 and on JVM 17+).
 */
internal class TinkEd25519PublicKey(private val raw32: ByteArray) : PublicKey {
    init {
        require(raw32.size == Ed25519SosCrypto.RAW_PUBLIC_KEY_SIZE_BYTES) {
            "Clave pública cruda Ed25519 debe medir exactamente 32 bytes"
        }
    }

    val rawBytes: ByteArray get() = raw32.copyOf()

    override fun getAlgorithm(): String = "Ed25519"
    override fun getFormat(): String = "X.509"
    override fun getEncoded(): ByteArray = Ed25519SosCrypto.ED25519_SPKI_HEADER + raw32

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is PublicKey) return false
        return encoded.contentEquals(other.encoded)
    }

    override fun hashCode(): Int = encoded.contentHashCode()
}

/**
 * Portable Ed25519 PrivateKey wrapper encoding standard 48-byte PKCS#8 DER.
 */
internal class TinkEd25519PrivateKey(private val raw32: ByteArray) : PrivateKey {
    init {
        require(raw32.size == Ed25519SosCrypto.RAW_PRIVATE_KEY_SIZE_BYTES) {
            "Clave privada cruda Ed25519 debe medir exactamente 32 bytes"
        }
    }

    val rawBytes: ByteArray get() = raw32.copyOf()

    override fun getAlgorithm(): String = "Ed25519"
    override fun getFormat(): String = "PKCS#8"
    override fun getEncoded(): ByteArray = Ed25519SosCrypto.ED25519_PKCS8_HEADER + raw32

    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is PrivateKey) return false
        return encoded.contentEquals(other.encoded)
    }

    override fun hashCode(): Int = encoded.contentHashCode()
}

/**
 * Gestor criptográfico asimétrico Ed25519 para tramas de emergencia SOS y ACK (Fase 6 · Hito 4).
 *
 * Modelo de Seguridad:
 * 1. Firma Asimétrica Ed25519 (RFC 8032):
 *    - Firma de 64 bytes generada sobre el payload canónico inmutable (14 bytes en SOS, 10 bytes en ACK).
 *    - Inmune a manipulación de coordenadas, tipo de incidente o grupo sanguíneo.
 * 2. Protección de Clave Privada (AndroidKeyStore Envelope):
 *    - En dispositivo Android real (context != null):
 *      Intenta usar par de claves nativo en AndroidKeyStore si el hardware lo soporta (API 33+).
 *      Fallback de resiliencia: genera par Ed25519 puro y cifra la clave privada PKCS#8 con una
 *      Key-Encrypting-Key (KEK) AES-256-GCM alojada en AndroidKeyStore (`rbs_sos_kek_v1`).
 *      La clave privada NUNCA se persiste en texto plano en disco ni en logs.
 *    - En entorno JVM / Tests unitarios (context == null):
 *      Genera par de claves Ed25519 en memoria volátil sin dependencias de Android.
 */
class Ed25519SosCrypto(
    private val context: Context? = null
) {
    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val SOS_KEY_ALIAS = "rbs_sos_ed25519_key_v1"
        private const val KEK_ALIAS = "rbs_sos_kek_v1"
        private const val PREFS_NAME = "rbs_sos_crypto_prefs"
        private const val KEY_WRAPPED_PRIVATE_KEY = "wrapped_sos_priv_key_v1"
        private const val KEY_PUBLIC_KEY_SPKI = "sos_pub_key_spki_v1"
        private const val KEY_IV = "sos_key_iv_v1"

        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
        private const val GCM_IV_BYTES = 12
        private const val GCM_TAG_BITS = 128

        /** Tamaño de la clave pública Ed25519 cruda (sin cabecera SPKI). */
        const val RAW_PUBLIC_KEY_SIZE_BYTES = 32
        /** Tamaño de la semilla privada Ed25519 cruda (sin cabecera PKCS#8). */
        const val RAW_PRIVATE_KEY_SIZE_BYTES = 32

        /**
         * Cabecera SPKI DER estándar de 12 bytes para clave pública Ed25519 (OID 1.3.101.112).
         * 30 2a 30 05 06 03 2b 65 70 03 21 00 + [32 bytes raw key]
         */
        val ED25519_SPKI_HEADER = byteArrayOf(
            0x30.toByte(), 0x2a.toByte(), 0x30.toByte(), 0x05.toByte(),
            0x06.toByte(), 0x03.toByte(), 0x2b.toByte(), 0x65.toByte(),
            0x70.toByte(), 0x03.toByte(), 0x21.toByte(), 0x00.toByte()
        )

        /**
         * Cabecera PKCS#8 DER estándar de 16 bytes (RFC 8410) para clave privada Ed25519.
         * 30 2e 02 01 00 30 05 06 03 2b 65 70 04 22 04 20 + [32 bytes raw seed]
         */
        val ED25519_PKCS8_HEADER = byteArrayOf(
            0x30.toByte(), 0x2e.toByte(), 0x02.toByte(), 0x01.toByte(),
            0x00.toByte(), 0x30.toByte(), 0x05.toByte(), 0x06.toByte(),
            0x03.toByte(), 0x2b.toByte(), 0x65.toByte(), 0x70.toByte(),
            0x04.toByte(), 0x22.toByte(), 0x04.toByte(), 0x20.toByte()
        )

        /** Genera un par Ed25519 portable mediante Tink (funciona en Android API 26-36 y JVM). */
        fun generateEd25519KeyPair(): KeyPair {
            val kp = Ed25519Sign.KeyPair.newKeyPair()
            return KeyPair(
                TinkEd25519PublicKey(kp.publicKey),
                TinkEd25519PrivateKey(kp.privateKey)
            )
        }

        /**
         * Importa una clave pública Ed25519 a partir de sus 32 bytes crudos.
         */
        fun importRawPublicKey(raw32: ByteArray): PublicKey {
            require(raw32.size == RAW_PUBLIC_KEY_SIZE_BYTES) {
                "Clave pública cruda Ed25519 debe medir exactamente 32 bytes"
            }
            return TinkEd25519PublicKey(raw32.copyOf())
        }

        /**
         * Extrae los 32 bytes crudos de una clave pública Ed25519 codificada en SPKI.
         */
        fun exportRawPublicKey(publicKey: PublicKey): ByteArray {
            if (publicKey is TinkEd25519PublicKey) return publicKey.rawBytes
            val encoded = publicKey.encoded
            return if (encoded.size == 44 && startsWithHeader(encoded, ED25519_SPKI_HEADER)) {
                encoded.copyOfRange(12, 44)
            } else {
                encoded
            }
        }

        /**
         * Extrae los 32 bytes crudos de una clave privada Ed25519 (Tink o JCA PKCS#8).
         */
        fun exportRawPrivateKey(privateKey: PrivateKey): ByteArray {
            if (privateKey is TinkEd25519PrivateKey) return privateKey.rawBytes
            val encoded = privateKey.encoded
                ?: throw IllegalArgumentException("Clave privada Ed25519 sin codificación PKCS#8")
            return extractRawPrivateFromPkcs8(encoded)
        }

        /**
         * Importa una clave pública Ed25519 codificada en SPKI DER (44 B) o cruda (32 B).
         */
        fun importPublicKeySpkiDer(der: ByteArray): PublicKey {
            val raw = when {
                der.size == 44 && startsWithHeader(der, ED25519_SPKI_HEADER) -> der.copyOfRange(12, 44)
                der.size == RAW_PUBLIC_KEY_SIZE_BYTES -> der.copyOf()
                else -> throw IllegalArgumentException(
                    "Clave pública Ed25519 SPKI inválida: ${der.size} bytes"
                )
            }
            return TinkEd25519PublicKey(raw)
        }

        /**
         * Importa una clave pública Ed25519 codificada en Base64 (formato SPKI DER).
         */
        fun importPublicKeySpkiBase64(b64: String): PublicKey {
            val der = Base64.getDecoder().decode(b64)
            return importPublicKeySpkiDer(der)
        }

        /**
         * Importa una clave privada Ed25519 desde PKCS#8 DER (48 B) o semilla cruda (32 B).
         */
        fun importPrivateKeyPkcs8Der(der: ByteArray): PrivateKey =
            TinkEd25519PrivateKey(extractRawPrivateFromPkcs8(der))

        /**
         * Exporta una clave pública Ed25519 a Base64 (formato SPKI DER).
         */
        fun exportPublicKeySpkiBase64(publicKey: PublicKey): String =
            Base64.getEncoder().encodeToString(publicKey.encoded)

        /** Firma Ed25519 portable (RFC 8032) sin depender del proveedor JCA del SO. */
        fun signEd25519(data: ByteArray, privateKey: PrivateKey): ByteArray {
            val rawPriv = exportRawPrivateKey(privateKey)
            return try {
                val sig = Ed25519Sign(rawPriv).sign(data)
                require(sig.size == SosPacket.SIGNATURE_SIZE_BYTES) {
                    "Firma Ed25519 inválida: se esperaban ${SosPacket.SIGNATURE_SIZE_BYTES} bytes, obtenido: ${sig.size}"
                }
                sig
            } finally {
                rawPriv.fill(0)
            }
        }

        /** Verifica una firma Ed25519 de 64 bytes (RFC 8032) sin depender del proveedor JCA. */
        fun verifyEd25519(data: ByteArray, signature: ByteArray, publicKey: PublicKey): Boolean {
            if (signature.size != SosPacket.SIGNATURE_SIZE_BYTES) return false
            return try {
                val rawPub = exportRawPublicKey(publicKey)
                if (rawPub.size != RAW_PUBLIC_KEY_SIZE_BYTES) return false
                Ed25519Verify(rawPub).verify(signature, data)
                true
            } catch (_: GeneralSecurityException) {
                false
            } catch (_: Exception) {
                false
            }
        }

        /** Marcador interno RFC 8410 (OID Ed25519 + OCTET STRING 34B + OCTET STRING 32B) para PKCS#8 v1/v2. */
        private val ED25519_PKCS8_SEED_MARKER = byteArrayOf(
            0x06.toByte(), 0x03.toByte(), 0x2b.toByte(), 0x65.toByte(),
            0x70.toByte(), 0x04.toByte(), 0x22.toByte(), 0x04.toByte(),
            0x20.toByte()
        )

        private fun extractRawPrivateFromPkcs8(der: ByteArray): ByteArray {
            if (der.size == 48 && startsWithHeader(der, ED25519_PKCS8_HEADER)) {
                return der.copyOfRange(16, 48)
            }
            if (der.size == RAW_PRIVATE_KEY_SIZE_BYTES) {
                return der.copyOf()
            }
            val markerIdx = indexOfSubarray(der, ED25519_PKCS8_SEED_MARKER)
            if (markerIdx >= 0) {
                val seedStart = markerIdx + ED25519_PKCS8_SEED_MARKER.size
                if (seedStart + RAW_PRIVATE_KEY_SIZE_BYTES <= der.size) {
                    return der.copyOfRange(seedStart, seedStart + RAW_PRIVATE_KEY_SIZE_BYTES)
                }
            }
            if (der.size >= 34 && der[der.size - 34] == 0x04.toByte() && der[der.size - 33] == 0x20.toByte()) {
                return der.copyOfRange(der.size - 32, der.size)
            }
            throw IllegalArgumentException(
                "Clave privada Ed25519 PKCS#8 inválida: ${der.size} bytes"
            )
        }

        private fun indexOfSubarray(haystack: ByteArray, needle: ByteArray): Int {
            if (needle.isEmpty() || haystack.size < needle.size) return -1
            val limit = haystack.size - needle.size
            for (i in 0..limit) {
                var matched = true
                for (j in needle.indices) {
                    if (haystack[i + j] != needle[j]) {
                        matched = false
                        break
                    }
                }
                if (matched) return i
            }
            return -1
        }

        private fun startsWithHeader(bytes: ByteArray, header: ByteArray): Boolean {
            if (bytes.size < header.size) return false
            for (i in header.indices) {
                if (bytes[i] != header[i]) return false
            }
            return true
        }
    }

    @Volatile
    private var volatileKeyPair: KeyPair? = null

    /**
     * Obtiene el par de claves local del nodo o genera uno nuevo si no existe.
     */
    @Synchronized
    fun getOrCreateLocalKeyPair(): KeyPair {
        volatileKeyPair?.let { return it }

        if (context == null) {
            // Entorno JVM / Unit Tests
            val pair = generateEd25519KeyPair()
            volatileKeyPair = pair
            return pair
        }

        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val wrappedPrivB64 = prefs.getString(KEY_WRAPPED_PRIVATE_KEY, null)
        val pubB64 = prefs.getString(KEY_PUBLIC_KEY_SPKI, null)
        val ivB64 = prefs.getString(KEY_IV, null)

        if (wrappedPrivB64 != null && pubB64 != null && ivB64 != null) {
            try {
                val pubKey = importPublicKeySpkiBase64(pubB64)
                val privKey = unwrapPrivateKey(wrappedPrivB64, ivB64)
                val pair = KeyPair(pubKey, privKey)
                volatileKeyPair = pair
                return pair
            } catch (_: Exception) {
                // Si la KEK se invalidó o corrompió, regenera un nuevo par
            }
        }

        val pair = generateEd25519KeyPair()
        persistKeyPair(prefs, pair)
        volatileKeyPair = pair
        return pair
    }

    /**
     * Firma un arreglo arbitrario de bytes con la clave privada local Ed25519.
     * Retorna exactamente 64 bytes de firma.
     */
    fun sign(data: ByteArray, privateKey: PrivateKey = getOrCreateLocalKeyPair().private): ByteArray =
        signEd25519(data, privateKey)

    /**
     * Verifica la validez de una firma Ed25519 de 64 bytes contra los datos canónicos.
     */
    fun verify(data: ByteArray, signature: ByteArray, publicKey: PublicKey): Boolean =
        verifyEd25519(data, signature, publicKey)

    /**
     * Firma un [SosPacket] calculando la firma Ed25519 sobre sus 14 bytes canónicos (Opción B).
     * Retorna una copia inmutable del paquete con la firma de 64 bytes inyectada.
     */
    fun signSos(packet: SosPacket, privateKey: PrivateKey = getOrCreateLocalKeyPair().private): SosPacket {
        val signature = sign(packet.getSignableData(), privateKey)
        return packet.copy(signature = signature)
    }

    /**
     * Verifica la autenticidad e integridad de un [SosPacket] utilizando la clave pública del emisor.
     */
    fun verifySos(packet: SosPacket, publicKey: PublicKey): Boolean {
        return verify(packet.getSignableData(), packet.signature, publicKey)
    }

    /**
     * Firma un [SosAckPacket] calculando la firma Ed25519 sobre sus 10 bytes canónicos.
     * Retorna una copia inmutable del paquete con la firma de 64 bytes inyectada.
     */
    fun signSosAck(ack: SosAckPacket, privateKey: PrivateKey = getOrCreateLocalKeyPair().private): SosAckPacket {
        val signature = sign(ack.getSignableData(), privateKey)
        return ack.copy(signature = signature)
    }

    /**
     * Verifica la autenticidad e integridad de un [SosAckPacket] utilizando la clave pública del emisor del ACK.
     */
    fun verifySosAck(ack: SosAckPacket, publicKey: PublicKey): Boolean {
        return verify(ack.getSignableData(), ack.signature, publicKey)
    }

    // --- Persistencia cifrada en AndroidKeyStore Envelope ---

    private fun getOrCreateKek(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (keyStore.containsAlias(KEK_ALIAS)) {
            val entry = keyStore.getEntry(KEK_ALIAS, null) as? KeyStore.SecretKeyEntry
            if (entry != null) return entry.secretKey
        }

        val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val spec = KeyGenParameterSpec.Builder(
            KEK_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()

        keyGenerator.init(spec)
        return keyGenerator.generateKey()
    }

    private fun persistKeyPair(prefs: SharedPreferences, pair: KeyPair) {
        val kek = getOrCreateKek()

        // AndroidKeyStore exige generar el IV durante init() cuando la KEK usa
        // cifrado aleatorio (randomizedEncryptionRequired = true, valor por defecto).
        // Pasar un GCMParameterSpec aqui lanza InvalidAlgorithmParameterException
        // ("Caller-provided IV not permitted") y mata la app al publicar la clave SOS.
        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, kek)
        val iv = cipher.iv
        check(iv.size == GCM_IV_BYTES) {
            "IV generado por AndroidKeyStore inesperado: ${iv.size} bytes"
        }
        val wrappedPriv = cipher.doFinal(pair.private.encoded)

        prefs.edit()
            .putString(KEY_WRAPPED_PRIVATE_KEY, Base64.getEncoder().encodeToString(wrappedPriv))
            .putString(KEY_PUBLIC_KEY_SPKI, exportPublicKeySpkiBase64(pair.public))
            .putString(KEY_IV, Base64.getEncoder().encodeToString(iv))
            .commit()
    }

    private fun unwrapPrivateKey(wrappedPrivB64: String, ivB64: String): PrivateKey {
        val kek = getOrCreateKek()
        val iv = Base64.getDecoder().decode(ivB64)
        val wrappedPriv = Base64.getDecoder().decode(wrappedPrivB64)

        val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, kek, GCMParameterSpec(GCM_TAG_BITS, iv))
        val privBytes = cipher.doFinal(wrappedPriv)

        return importPrivateKeyPkcs8Der(privBytes)
    }
}

