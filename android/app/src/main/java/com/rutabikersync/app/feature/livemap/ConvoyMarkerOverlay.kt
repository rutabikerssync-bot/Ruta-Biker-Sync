package com.rutabikersync.app.feature.livemap

import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.offset
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.zIndex
import com.rutabikersync.app.feature.routes.LatLngPoint
import org.maplibre.android.geometry.LatLng
import org.maplibre.android.maps.MapLibreMap
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/** Debe coincidir con la cadencia de GPS y con `CAMERA_ANIMATION_MS` de la cámara. */
private const val MARKER_INTERPOLATION_MS = 1_000f

/**
 * Capa de avatares del convoy sobre el mapa.
 *
 * Se extrae de `LiveMapScreen` para que la interpolación por frame no recomponga la
 * pantalla completa ni el `AndroidView` de MapLibre (que ya está cerca del límite de
 * instrucciones de ART).
 *
 * Dos correcciones de navegación:
 *  1. Las posiciones se interpolan en la UI cada frame entre `prev` y `target`. Antes
 *     `interpolateMarkers()` no se invocaba y los avatares saltaban una vez por segundo.
 *  2. La proyección se recalcula también mientras la cámara se mueve (arrastre, giro o
 *     inclinación). Antes solo se refrescaba al quedar quieta, por lo que los avatares
 *     parecían no moverse con el mapa.
 */
@Composable
fun ConvoyMarkerOverlay(
    state: LiveMapUiState,
    map: MapLibreMap?,
    selfShortId: UShort,
    activeWaypoints: List<LatLngPoint>,
    cameraProjectionRevision: State<Int>,
    onSelectRider: (UShort?) -> Unit,
    onFocusPeer: (UShort) -> Unit,
    modifier: Modifier = Modifier
) {
    BoxWithConstraints(modifier = modifier) {
        val widthPx = constraints.maxWidth.toFloat().coerceAtLeast(1f)
        val heightPx = constraints.maxHeight.toFloat().coerceAtLeast(1f)

        val frameAlpha = rememberMarkerFrameAlpha(state.lastFrameUpdatedAtEpochMs)

        val displayMarkers = remember(state.markers, frameAlpha) {
            if (frameAlpha >= 1f) {
                state.markers
            } else {
                state.markers.map { marker ->
                    marker.copy(
                        displayLatitude = lerpCoordinate(
                            marker.prevLatitude,
                            marker.targetLatitude,
                            frameAlpha
                        ),
                        displayLongitude = lerpCoordinate(
                            marker.prevLongitude,
                            marker.targetLongitude,
                            frameAlpha
                        )
                    )
                }
            }
        }

        // Precalcular segmentos de la ruta UNA SOLA VEZ por cambio de polilínea (cero Haversine a 60 FPS).
        val preparedRoute = remember(activeWaypoints) {
            ConvoyRouteProjection.prepare(activeWaypoints)
        }
        // Convoy sobre la vía: se proyectan los peers reales sobre la polilínea activa.
        // Sin ruta, ConvoyRouteProjection devuelve vacío y se usa la posición exacta.
        val convoyPlacements = remember(displayMarkers, preparedRoute, selfShortId) {
            ConvoyRouteProjection.layout(displayMarkers, preparedRoute, selfShortId)
        }
        val orderedConvoyMarkers = remember(displayMarkers, convoyPlacements, selfShortId) {
            displayMarkers.sortedWith(
                compareByDescending<RiderMarkerUiModel> { it.shortId == selfShortId }
                    .thenBy { convoyPlacements[it.shortId]?.cumulativeMeters ?: Int.MAX_VALUE }
            )
        }

        // La proyección nativa considera zoom, tilt, rotación y viewport reales. Leer la
        // revisión en cada movimiento de cámara mantiene los avatares pegados al mapa.
        @Suppress("UNUSED_VARIABLE")
        val projectionRevision = cameraProjectionRevision.value

        var lastScreenOffset: IntOffset? = null
        orderedConvoyMarkers.forEach { marker ->
            val placement = convoyPlacements[marker.shortId]
            val displayLat = placement?.latitude ?: marker.displayLatitude
            val displayLon = placement?.longitude ?: marker.displayLongitude
            val point = map?.projection?.toScreenLocation(LatLng(displayLat, displayLon))
                ?: return@forEach
            if (!RiderViewportLayout.isPointVisible(point.x, point.y, widthPx, heightPx)) {
                val edgePlacement = ViewportEdgeProjector.project(point.x, point.y, widthPx, heightPx)
                if (edgePlacement != null) {
                    ViewportEdgeMarker(
                        marker = marker,
                        placement = edgePlacement,
                        onClick = {
                            onSelectRider(marker.shortId)
                            onFocusPeer(marker.shortId)
                        }
                    )
                }
                return@forEach
            }

            var xOffsetPx = point.x.roundToInt() - 36
            var yOffsetPx = point.y.roundToInt() - 36
            val previous = lastScreenOffset
            if (previous != null &&
                abs(xOffsetPx - previous.x) < 44 &&
                abs(yOffsetPx - previous.y) < 44
            ) {
                val headingRad = Math.toRadians((placement?.headingDegrees ?: marker.bearingDegrees).toDouble())
                xOffsetPx += (sin(headingRad) * 32.0).roundToInt()
                yOffsetPx -= (cos(headingRad) * 32.0).roundToInt()
            }
            lastScreenOffset = IntOffset(xOffsetPx, yOffsetPx)

            val markerLeaderText = LeaderDistanceFormatter.format(
                meters = marker.distanceToLeaderMeters,
                isLeader = marker.rideRole == RiderRideRole.LEADER ||
                    marker.shortId == state.leaderPin?.leaderShortId,
                hasGpsFix = state.gpsFixed
            )
            RiderMarker(
                marker = marker,
                isSelected = state.selectedRiderShortId == marker.shortId,
                onClick = { onSelectRider(marker.shortId) },
                modifier = Modifier
                    .offset { IntOffset(xOffsetPx, yOffsetPx) }
                    .zIndex(if (marker.shortId == selfShortId) 2f else 1f),
                headingDegrees = placement?.headingDegrees ?: marker.bearingDegrees,
                leaderDistanceText = markerLeaderText
            )
        }
    }
}

/**
 * Avanza `alpha` de 0 a 1 durante [MARKER_INTERPOLATION_MS] y detiene el reloj de
 * frames al terminar. Se reinicia cuando llega un frame nuevo del ViewModel.
 */
@Composable
private fun rememberMarkerFrameAlpha(restartKey: Long): Float {
    var alpha by remember { mutableFloatStateOf(1f) }
    LaunchedEffect(restartKey) {
        alpha = 0f
        var startNanos = -1L
        while (true) {
            val finished = withFrameNanos { now ->
                if (startNanos < 0L) startNanos = now
                val progress = ((now - startNanos) / 1_000_000f) / MARKER_INTERPOLATION_MS
                alpha = progress.coerceIn(0f, 1f)
                progress >= 1f
            }
            if (finished) break
        }
    }
    return alpha
}

private fun lerpCoordinate(start: Double, end: Double, alpha: Float): Double =
    start + (end - start) * alpha.coerceIn(0f, 1f)
