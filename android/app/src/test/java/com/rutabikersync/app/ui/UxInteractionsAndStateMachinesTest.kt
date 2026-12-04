package com.rutabikersync.app.ui

import com.rutabikersync.app.core.ui.BitmapMemoryCache
import com.rutabikersync.app.feature.groups.ClubBannerClassifier
import com.rutabikersync.app.feature.groups.ClubBannerTone
import com.rutabikersync.app.feature.livemap.CockpitHudStyle
import com.rutabikersync.app.feature.mesh.TacticalQuickReplyCatalog
import com.rutabikersync.app.feature.mesh.TacticalSmartScrollPolicy
import com.rutabikersync.app.feature.profile.ProfileEditValidation
import com.rutabikersync.app.ui.navigation.RodadasPolicy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UxInteractionsAndStateMachinesTest {

    @Test
    fun `RodadasPolicy operational status never reports fake weather and reflects real ride state`() {
        val activeConvoy = RodadasPolicy.operationalStatusSubtitle(
            primaryGroupName = "Lobos MC",
            rideActiveNow = true,
            participantsCount = 6
        )
        assertTrue(activeConvoy.contains("6"))
        assertFalse(activeConvoy.contains("28°C"))

        val activeSolo = RodadasPolicy.operationalStatusSubtitle(
            primaryGroupName = null,
            rideActiveNow = true,
            participantsCount = 0
        )
        assertEquals(
            RodadasPolicy.OperationalStatusKind.RIDE_ACTIVE,
            RodadasPolicy.resolveOperationalStatusKind(null, true, 0)
        )
        assertFalse(activeSolo.contains("Clima"))

        val clubReady = RodadasPolicy.operationalStatusSubtitle(
            primaryGroupName = "Águilas MC",
            rideActiveNow = false,
            participantsCount = 0
        )
        assertTrue(clubReady.contains("Águilas MC"))

        val soloReady = RodadasPolicy.operationalStatusSubtitle(
            primaryGroupName = null,
            rideActiveNow = false,
            participantsCount = 0
        )
        assertEquals(
            RodadasPolicy.OperationalStatusKind.MESH_READY,
            RodadasPolicy.resolveOperationalStatusKind(null, false, 0)
        )
        assertTrue(soloReady.contains("BLE"))
    }

    @Test
    fun `RodadasPolicy gates club route creation strictly to leaders with no scheduled ride`() {
        assertEquals(
            RodadasPolicy.ClubConvocationCta.HIDDEN_NO_CLUB,
            RodadasPolicy.resolveClubConvocationCta(
                hasPrimaryGroup = false,
                canPublishClubRoute = true,
                hasScheduledRide = false
            )
        )
        assertEquals(
            RodadasPolicy.ClubConvocationCta.SHOW_LEADER_CREATE,
            RodadasPolicy.resolveClubConvocationCta(
                hasPrimaryGroup = true,
                canPublishClubRoute = true,
                hasScheduledRide = false
            )
        )
        assertEquals(
            RodadasPolicy.ClubConvocationCta.SHOW_MEMBER_INFO_ONLY,
            RodadasPolicy.resolveClubConvocationCta(
                hasPrimaryGroup = true,
                canPublishClubRoute = false,
                hasScheduledRide = false
            )
        )
        assertEquals(
            RodadasPolicy.ClubConvocationCta.HIDDEN_SCHEDULED,
            RodadasPolicy.resolveClubConvocationCta(
                hasPrimaryGroup = true,
                canPublishClubRoute = true,
                hasScheduledRide = true
            )
        )
    }

    @Test
    fun `ClubBannerClassifier classifies offline and error banners as ERROR never SUCCESS`() {
        assertEquals(
            ClubBannerTone.ERROR,
            ClubBannerClassifier.classify("🔴 Fastify offline (Failed to connect to /127.0.0.1:3000)")
        )
        assertEquals(
            ClubBannerTone.ERROR,
            ClubBannerClassifier.classify("⚠️ No se pudo sincronizar el club")
        )
        assertEquals(
            ClubBannerTone.ERROR,
            ClubBannerClassifier.classify("Error 500 al crear convocatoria")
        )
        assertEquals(
            ClubBannerTone.WARNING,
            ClubBannerClassifier.classify("🛡️ Estatuto biker: solo puedes liderar un club")
        )
        assertEquals(
            ClubBannerTone.WARNING,
            ClubBannerClassifier.classify("2 cambios pendientes", isPending = true)
        )
        assertEquals(
            ClubBannerTone.SUCCESS,
            ClubBannerClassifier.classify("Club sincronizado correctamente")
        )
    }

    @Test
    fun `TacticalQuickReplyCatalog exposes 5 glove chips all within BLE 120-byte limit`() {
        assertEquals(5, TacticalQuickReplyCatalog.gloveChips.size)
        assertTrue(TacticalQuickReplyCatalog.allWithinBleByteLimit())
        val labels = TacticalQuickReplyCatalog.gloveChips.map { it.label }
        assertTrue(labels.any { it.contains("Gasolina") })
        assertTrue(labels.any { it.contains("Pinchazo") })
        assertTrue(labels.any { it.contains("Todo bien") })
        assertTrue(labels.any { it.contains("Reagrupar") })
        assertTrue(labels.any { it.contains("Pausa 5m") })
    }

    @Test
    fun `TacticalSmartScrollPolicy shows floating chip only when scrolled away with unseen messages`() {
        assertTrue(TacticalSmartScrollPolicy.isNearBottom(lastVisibleItemIndex = 9, totalItemsCount = 10))
        assertTrue(TacticalSmartScrollPolicy.isNearBottom(lastVisibleItemIndex = 8, totalItemsCount = 10))
        assertFalse(TacticalSmartScrollPolicy.isNearBottom(lastVisibleItemIndex = 3, totalItemsCount = 10))

        assertTrue(
            TacticalSmartScrollPolicy.shouldShowNewMessagesChip(
                lastVisibleItemIndex = 3,
                totalItemsCount = 10,
                unseenCount = 2
            )
        )
        assertFalse(
            TacticalSmartScrollPolicy.shouldShowNewMessagesChip(
                lastVisibleItemIndex = 9,
                totalItemsCount = 10,
                unseenCount = 2
            )
        )
        assertFalse(
            TacticalSmartScrollPolicy.shouldShowNewMessagesChip(
                lastVisibleItemIndex = 3,
                totalItemsCount = 10,
                unseenCount = 0
            )
        )
    }

    @Test
    fun `CockpitHudStyle enforces glove ergonomics and high-contrast sunlight constants`() {
        assertTrue(CockpitHudStyle.PRIMARY_TELEMETRY_SP >= 16)
        assertTrue(CockpitHudStyle.HIGH_CONTRAST_SURFACE_ALPHA >= 0.88f)
        assertTrue(CockpitHudStyle.MIN_GLOVE_CONTROL_DP >= 56)
        assertTrue(CockpitHudStyle.MIN_TOUCH_TARGET_DP >= 48)
        assertEquals("tnum", CockpitHudStyle.TABULAR_NUMERALS_FEATURE)
    }

    @Test
    fun `ProfileEditValidation validates biker alias, year, and displacement bounds`() {
        val valid = ProfileEditValidation.validate(
            aliasBiker = "Halcón",
            motorcycleYear = "2024",
            motorcycleDisplacement = "900"
        )
        assertTrue(valid.isValid)
        assertNull(valid.aliasError)
        assertNull(valid.yearError)
        assertNull(valid.displacementError)

        val shortAlias = ProfileEditValidation.validate(
            aliasBiker = "Al",
            motorcycleYear = "",
            motorcycleDisplacement = ""
        )
        assertFalse(shortAlias.isValid)
        assertNotNull(shortAlias.aliasError)

        val invalidBike = ProfileEditValidation.validate(
            aliasBiker = "Halcón",
            motorcycleYear = "1899",
            motorcycleDisplacement = "99999"
        )
        assertFalse(invalidBike.isValid)
        assertNotNull(invalidBike.yearError)
        assertNotNull(invalidBike.displacementError)
    }

    @Test
    fun `BitmapMemoryCache computeInSampleSize computes power-of-two downsampling accurately`() {
        assertEquals(1, BitmapMemoryCache.computeInSampleSize(256, 256, 256))
        assertEquals(2, BitmapMemoryCache.computeInSampleSize(512, 512, 256))
        assertEquals(4, BitmapMemoryCache.computeInSampleSize(1024, 1024, 256))
        assertEquals(8, BitmapMemoryCache.computeInSampleSize(2048, 2048, 256))
        assertEquals(1, BitmapMemoryCache.computeInSampleSize(0, 0, 256))
    }
}
