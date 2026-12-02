package com.rutabikersync.app.feature.groups

import java.security.SecureRandom

/**
 * Huella de logo para clubes que todavía no tienen una imagen propia.
 *
 * `POST /v1/groups` exige 16 hex y aplica unicidad de logo (R5.2). La pantalla
 * de creación aún no permite elegir logo, así que antes se enviaba la misma
 * constante para todos los clubes: el segundo club de un país chocaba siempre
 * con el primero (distancia Hamming 0) y el backend respondía 409, revirtiendo
 * la creación.
 *
 * Una huella aleatoria por club mantiene R5.2 operativa para logos reales y
 * evita que el placeholder bloquee la creación.
 */
object ClubLogoPhash {
    /** Valor que enviaban las versiones anteriores; el backend lo ignora en R5.2. */
    const val LEGACY_PLACEHOLDER = "123456789abcdef0"

    private const val HEX = "0123456789abcdef"

    fun random(random: SecureRandom = SecureRandom()): String {
        val bytes = ByteArray(8)
        random.nextBytes(bytes)
        return buildString(16) {
            for (byte in bytes) {
                val value = byte.toInt() and 0xFF
                append(HEX[value ushr 4])
                append(HEX[value and 0x0F])
            }
        }
    }
}
