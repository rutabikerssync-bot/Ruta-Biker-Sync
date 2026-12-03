package com.rutabikersync.app.feature.auth

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ProfileHydrationTest {

    private val local = UserProfile(
        uid = "uid-1",
        email = "piloto@biker.com",
        aliasBiker = "Halcon",
        motorcycleModel = "Tenere 700",
        pinColorHex = "#16A34A",
        emergencyContactName = "Laura",
        emergencyContactPhone = "04121234567",
        bloodType = BloodType.O_POS
    )

    @Test
    fun `parse devuelve null si el cuerpo no identifica al usuario`() {
        assertNull(ProfileHydration.parse(null))
        assertNull(ProfileHydration.parse(buildJsonObject { put("displayName", "X") }))
    }

    @Test
    fun `parse lee los campos enriquecidos del backend`() {
        val body = buildJsonObject {
            put("id", "uid-1")
            put("email", "piloto@biker.com")
            put("displayName", "Halcon")
            put("photoBase64", "foto")
            put("motorcycleBrand", "Yamaha")
            put("motorcycleModel", "Tenere 700")
            put("motorcycleDisplacement", 689)
            put("motorcycleYear", 2021)
        }
        val remote = ProfileHydration.parse(body)
        assertEquals("Halcon", remote?.displayName)
        assertEquals("foto", remote?.photoBase64)
        assertEquals("Yamaha", remote?.motorcycleBrand)
        assertEquals(689, remote?.motorcycleDisplacement)
        assertEquals(2021, remote?.motorcycleYear)
    }

    @Test
    fun `merge nunca pisa una edicion local existente`() {
        val remote = RemoteProfileSnapshot(
            displayName = "OtroNombre",
            bikeModel = "OtraMoto",
            photoBase64 = "foto-remota",
            motorcycleBrand = "OtraMarca",
            motorcycleDisplacement = 1200
        )

        val merged = ProfileHydration.merge(local, remote)

        assertEquals("Halcon", merged.aliasBiker)
        assertEquals("Tenere 700", merged.motorcycleModel)
        assertEquals("#16A34A", merged.pinColorHex)
        assertEquals("foto-remota", merged.photoBase64)
        assertEquals("OtraMarca", merged.motorcycleBrand)
        // El desplazamiento local estaba vacío (0): se hidrata desde el backend.
        assertEquals(1200, merged.motorcycleDisplacement)
        // Contacto de emergencia: solo local, jamás proviene del backend.
        assertEquals("Laura", merged.emergencyContactName)
        assertEquals("04121234567", merged.emergencyContactPhone)
    }

    @Test
    fun `merge rellena solo campos locales vacios`() {
        val vacio = local.copy(
            aliasBiker = "",
            motorcycleModel = "",
            photoBase64 = null,
            motorcycleBrand = "",
            motorcycleDisplacement = 0
        )
        val remote = RemoteProfileSnapshot(
            displayName = "NuevoAlias",
            bikeModel = "BMW R1250GS",
            photoBase64 = "foto-remota",
            motorcycleBrand = "BMW",
            motorcycleDisplacement = 1254
        )

        val merged = ProfileHydration.merge(vacio, remote)

        assertEquals("NuevoAlias", merged.aliasBiker)
        assertEquals("BMW R1250GS", merged.motorcycleModel)
        assertEquals("foto-remota", merged.photoBase64)
        assertEquals("BMW", merged.motorcycleBrand)
        assertEquals(1254, merged.motorcycleDisplacement)
        assertEquals("Laura", merged.emergencyContactName)
    }
}
