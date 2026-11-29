package com.rutabikersync.app.core.power

import org.junit.Assert.assertEquals
import org.junit.Test

/** Contrato del perfil de rodada que evita escaneo Wi-Fi activo mientras la malla BLE trabaja. */
class RideLocationProviderPolicyTest {

    private val candidates = listOf("fused", "gps", RideLocationProviderPolicy.NETWORK_PROVIDER_NAME)

    @Test
    fun `en rodada activa se descarta network si hay fused o gps`() {
        assertEquals(
            listOf("fused", "gps"),
            RideLocationProviderPolicy.subscriptionProviders(true, candidates)
        )
    }

    @Test
    fun `fuera de rodada se conservan todos los proveedores`() {
        assertEquals(candidates, RideLocationProviderPolicy.subscriptionProviders(false, candidates))
    }

    @Test
    fun `sin gps ni fused network se conserva como ultimo recurso`() {
        val onlyNetwork = listOf(RideLocationProviderPolicy.NETWORK_PROVIDER_NAME)
        assertEquals(
            onlyNetwork,
            RideLocationProviderPolicy.subscriptionProviders(true, onlyNetwork)
        )
    }
}
