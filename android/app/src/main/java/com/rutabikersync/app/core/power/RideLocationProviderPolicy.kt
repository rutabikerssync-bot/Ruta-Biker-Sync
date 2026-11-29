package com.rutabikersync.app.core.power

/**
 * Perfil de rodada para geolocalización (P2 del plan BLE/PTT, 2026-11-29).
 *
 * [LocationManager.NETWORK_PROVIDER] deriva posición escaneando Wi-Fi y torrescelulares.
 * Suscribirse a él cada 1 s durante una rodada compite directamente con los scans BLE
 * que ya están under pressure en MIUI/HyperOS (ver `docs/evidence/ble_rx_diagnostic_20261124`).
 *
 * Política: en rodada activa se usan únicamente proveedores satelitales/fusionados cuando
 * existen; `network` se conserva como último recurso para no dejar al usuario sin posición
 * en dispositivos sin GPS. Fuera de rodada se mantienen todos los proveedores históricos.
 *
 * Esta clase es pura (sin Android Framework) para poder verificar el contrato en JVM.
 */
object RideLocationProviderPolicy {
    const val NETWORK_PROVIDER_NAME = "network"

    /**
     * @param rideActive true mientras la sesión esté en RUNNING o CONFIRMING_STOP.
     * @param candidates proveedores que la app iba a suscribir, en orden de preferencia.
     */
    fun subscriptionProviders(rideActive: Boolean, candidates: List<String>): List<String> {
        if (!rideActive) return candidates
        val withoutNetwork = candidates.filter { it != NETWORK_PROVIDER_NAME }
        // Si no hay GPS/fused disponible, conservar network es mejor que perder la posición.
        return withoutNetwork.ifEmpty { candidates }
    }
}
