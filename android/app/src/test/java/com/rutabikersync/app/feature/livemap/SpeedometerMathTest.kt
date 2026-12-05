package com.rutabikersync.app.feature.livemap

import org.junit.Assert.assertEquals
import org.junit.Test

class SpeedometerMathTest {

    @Test
    fun `clampSpeed acota valores negativos, mayores al maximo y no finitos`() {
        assertEquals(0f, SpeedometerMath.clampSpeed(-15f), 0.001f)
        assertEquals(0f, SpeedometerMath.clampSpeed(0f), 0.001f)
        assertEquals(85f, SpeedometerMath.clampSpeed(85f), 0.001f)
        assertEquals(220f, SpeedometerMath.clampSpeed(260f), 0.001f)
        assertEquals(0f, SpeedometerMath.clampSpeed(Float.NaN), 0.001f)
        assertEquals(0f, SpeedometerMath.clampSpeed(Float.POSITIVE_INFINITY), 0.001f)
        assertEquals(0f, SpeedometerMath.clampSpeed(Float.NEGATIVE_INFINITY), 0.001f)
    }

    @Test
    fun `speedToNeedleAngleDegrees mapea linealmente 0 a 220 kmh en el arco 150 a 390 grados`() {
        assertEquals(150f, SpeedometerMath.speedToNeedleAngleDegrees(0f), 0.01f)
        assertEquals(270f, SpeedometerMath.speedToNeedleAngleDegrees(110f), 0.01f)
        assertEquals(390f, SpeedometerMath.speedToNeedleAngleDegrees(220f), 0.01f)
        assertEquals(390f, SpeedometerMath.speedToNeedleAngleDegrees(300f), 0.01f)
    }

    @Test
    fun `majorTicks genera escala de 0 a 220 en saltos de 20`() {
        assertEquals(
            listOf(0, 20, 40, 60, 80, 100, 120, 140, 160, 180, 200, 220),
            SpeedometerMath.majorTicks()
        )
    }
}
