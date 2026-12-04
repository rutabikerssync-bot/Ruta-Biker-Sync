package com.rutabikersync.app.feature.livemap

import com.rutabikersync.app.feature.routes.LatLngPoint
import com.rutabikersync.app.feature.routes.MotorcycleRoutingEngine
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sqrt

/**
 * Posición visual de un rider dentro del convoy.
 *
 * [latitude]/[longitude] son el punto de la polilínea real más cercano al peer
 * cuando éste está dentro de [ConvoyRouteProjection.SNAP_THRESHOLD_METERS].
 * Si está fuera, son exactamente las coordenadas recibidas del peer (no se inventa
 * una posición). [visualOffsetAppliedMeters] documenta el único ajuste artificial:
 * la separación mínima para evitar que dos marcadores se solapen.
 */
data class ConvoyPlacement(
    val latitude: Double,
    val longitude: Double,
    val headingDegrees: Float,
    val isSnapped: Boolean,
    val distanceToRouteMeters: Int,
    val cumulativeMeters: Int,
    val visualOffsetAppliedMeters: Int = 0
)

/**
 * Precomputed route segment geometry + 32-segment AABB spatial blocks so 60 FPS
 * frame interpolation performs zero Haversine calculations and skips >90% of
 * distant segments with exact Euclidean lower-bound pruning.
 */
class PreparedRouteSegments internal constructor(
    internal val segments: List<ConvoyRouteProjection.Segment>,
    internal val blocks: List<ConvoyRouteProjection.SegmentBlock>,
    val totalLengthMeters: Double
) {
    val isEmpty: Boolean get() = segments.isEmpty()
}

/**
 * Proyección de peers sobre la ruta activa para que el convoy se vea alineado
 * sobre la vía. Toda la geometría de entrada es real (polilínea cacheada o
 * calculada); si no hay ruta, la función devuelve un mapa vacío y la UI usa la
 * posición exacta de cada peer.
 */
object ConvoyRouteProjection {

    /** Distancia máxima para considerar que un peer está sobre la vía. */
    const val SNAP_THRESHOLD_METERS = 50

    /** Separación recomendada entre marcadores consecutivos sobre la polilínea. */
    const val RECOMMENDED_SPACING_METERS = 18

    /** Separación mínima visual entre dos marcadores sobre la polilínea. */
    const val MIN_SPACING_METERS = 10

    private const val METERS_PER_DEG_LAT = 110540.0
    private const val METERS_PER_DEG_LON = 111320.0
    private const val BLOCK_SIZE = 32

    /**
     * Precalcula longitudes Haversine, distancias acumuladas, vectores proyectados
     * y bloques AABB una sola vez por cambio de ruta.
     */
    fun prepare(polyline: List<LatLngPoint>): PreparedRouteSegments {
        if (polyline.size < 2) return PreparedRouteSegments(emptyList(), emptyList(), 0.0)
        val segments = buildSegments(polyline)
        val blocks = buildBlocks(segments)
        val total = segments.lastOrNull()?.let { it.startCumulativeMeters + it.lengthMeters } ?: 0.0
        return PreparedRouteSegments(segments, blocks, total)
    }

    /**
     * Calcula la colocación de cada marcador reutilizando [PreparedRouteSegments] precalculados.
     */
    fun layout(
        markers: List<RiderMarkerUiModel>,
        prepared: PreparedRouteSegments,
        localShortId: UShort? = null
    ): Map<UShort, ConvoyPlacement> {
        if (prepared.isEmpty || markers.isEmpty()) return emptyMap()
        val segments = prepared.segments
        val totalLength = prepared.totalLengthMeters
        val placements = LinkedHashMap<UShort, ConvoyPlacement>(markers.size * 2)
        val onRoute = ArrayList<Pair<RiderMarkerUiModel, Projection>>(markers.size)

        for (marker in markers) {
            val point = LatLngPoint(marker.displayLatitude, marker.displayLongitude)
            val projection = project(point, prepared)
            if (projection.distanceToRouteMeters > SNAP_THRESHOLD_METERS) {
                placements[marker.shortId] = ConvoyPlacement(
                    latitude = point.latitude,
                    longitude = point.longitude,
                    headingDegrees = marker.bearingDegrees,
                    isSnapped = false,
                    distanceToRouteMeters = projection.distanceToRouteMeters.toInt(),
                    cumulativeMeters = projection.cumulativeMeters.toInt()
                )
            } else {
                onRoute += marker to projection
            }
        }

        if (onRoute.size > 1) {
            onRoute.sortBy { it.second.cumulativeMeters }
        }

        var previousCumulative: Double? = null
        for ((marker, projection) in onRoute) {
            val desired = previousCumulative?.let { it + RECOMMENDED_SPACING_METERS }
                ?: projection.cumulativeMeters
            val minimum = previousCumulative?.let { it + MIN_SPACING_METERS }
                ?: Double.NEGATIVE_INFINITY
            val target = maxOf(projection.cumulativeMeters, desired, minimum)
                .coerceAtMost(totalLength)
            previousCumulative = target
            val pointOnRoute = pointAtDistance(segments, target)
            placements[marker.shortId] = ConvoyPlacement(
                latitude = pointOnRoute.point.latitude,
                longitude = pointOnRoute.point.longitude,
                headingDegrees = if (marker.speedKmh > 0) marker.bearingDegrees else pointOnRoute.bearingDegrees,
                isSnapped = true,
                distanceToRouteMeters = projection.distanceToRouteMeters.toInt(),
                cumulativeMeters = target.toInt(),
                visualOffsetAppliedMeters = (target - projection.cumulativeMeters).toInt().coerceAtLeast(0)
            )
        }

        if (localShortId == null) return placements
        val local = placements.remove(localShortId) ?: return placements
        val ordered = LinkedHashMap<UShort, ConvoyPlacement>(placements.size + 1)
        ordered[localShortId] = local
        ordered.putAll(placements)
        return ordered
    }

    /**
     * Sobrecarga retrocompatible: construye o prepara segmentos y proyecta los marcadores.
     */
    fun layout(
        markers: List<RiderMarkerUiModel>,
        polyline: List<LatLngPoint>,
        localShortId: UShort? = null
    ): Map<UShort, ConvoyPlacement> {
        if (polyline.size < 2 || markers.isEmpty()) return emptyMap()
        return layout(markers, prepare(polyline), localShortId)
    }

    internal data class Segment(
        val start: LatLngPoint,
        val end: LatLngPoint,
        val startCumulativeMeters: Double,
        val lengthMeters: Double,
        val lonScaleMeters: Double,
        val ax: Double,
        val ay: Double,
        val abx: Double,
        val aby: Double,
        val invLengthSq: Double,
        val bearingDegrees: Float
    )

    private data class Projection(
        val point: LatLngPoint,
        val cumulativeMeters: Double,
        val distanceToRouteMeters: Double,
        val bearingDegrees: Float
    )

    private data class PointOnRoute(val point: LatLngPoint, val bearingDegrees: Float)

    private fun buildSegments(polyline: List<LatLngPoint>): List<Segment> {
        val segments = ArrayList<Segment>(polyline.size - 1)
        var cumulative = 0.0
        for (i in 0 until polyline.size - 1) {
            val a = polyline[i]
            val b = polyline[i + 1]
            val length = MotorcycleRoutingEngine.calculateHaversineKm(
                a.latitude, a.longitude, b.latitude, b.longitude
            ) * 1000.0
            val midLatRad = Math.toRadians((a.latitude + b.latitude) / 2.0)
            val cosLat = cos(midLatRad)
            val lonScale = METERS_PER_DEG_LON * cosLat
            val ax = a.longitude * lonScale
            val ay = a.latitude * METERS_PER_DEG_LAT
            val bx = b.longitude * lonScale
            val by = b.latitude * METERS_PER_DEG_LAT
            val abx = bx - ax
            val aby = by - ay
            val lengthSq = abx * abx + aby * aby
            val invLengthSq = if (lengthSq > 0.0) 1.0 / lengthSq else 0.0
            val bearing = if (abx == 0.0 && aby == 0.0) {
                0f
            } else {
                ((Math.toDegrees(atan2(abx, aby)) + 360.0) % 360.0).toFloat()
            }
            segments += Segment(
                start = a,
                end = b,
                startCumulativeMeters = cumulative,
                lengthMeters = length,
                lonScaleMeters = lonScale,
                ax = ax,
                ay = ay,
                abx = abx,
                aby = aby,
                invLengthSq = invLengthSq,
                bearingDegrees = bearing
            )
            cumulative += length
        }
        return segments
    }

    internal data class SegmentBlock(
        val startIndex: Int,
        val endExclusive: Int,
        val minLat: Double,
        val maxLat: Double,
        val minLon: Double,
        val maxLon: Double,
        val minCosLat: Double
    )

    private fun buildBlocks(segments: List<Segment>): List<SegmentBlock> {
        val blocks = ArrayList<SegmentBlock>((segments.size + BLOCK_SIZE - 1) / BLOCK_SIZE)
        var start = 0
        while (start < segments.size) {
            val end = minOf(start + BLOCK_SIZE, segments.size)
            var minLat = Double.POSITIVE_INFINITY
            var maxLat = Double.NEGATIVE_INFINITY
            var minLon = Double.POSITIVE_INFINITY
            var maxLon = Double.NEGATIVE_INFINITY
            var minLonScale = Double.POSITIVE_INFINITY
            for (i in start until end) {
                val s = segments[i]
                if (s.start.latitude < minLat) minLat = s.start.latitude
                if (s.end.latitude < minLat) minLat = s.end.latitude
                if (s.start.latitude > maxLat) maxLat = s.start.latitude
                if (s.end.latitude > maxLat) maxLat = s.end.latitude
                if (s.start.longitude < minLon) minLon = s.start.longitude
                if (s.end.longitude < minLon) minLon = s.end.longitude
                if (s.start.longitude > maxLon) maxLon = s.start.longitude
                if (s.end.longitude > maxLon) maxLon = s.end.longitude
                if (s.lonScaleMeters < minLonScale) minLonScale = s.lonScaleMeters
            }
            blocks += SegmentBlock(
                startIndex = start,
                endExclusive = end,
                minLat = minLat,
                maxLat = maxLat,
                minLon = minLon,
                maxLon = maxLon,
                minCosLat = minLonScale
            )
            start = end
        }
        return blocks
    }

    private fun project(point: LatLngPoint, prepared: PreparedRouteSegments): Projection {
        val segments = prepared.segments
        val blocks = prepared.blocks
        var bestDistSq = Double.MAX_VALUE
        var bestSegment: Segment = segments[0]
        var bestT = 0.0
        val py = point.latitude * METERS_PER_DEG_LAT

        for (bIdx in blocks.indices) {
            val block = blocks[bIdx]
            if (bestDistSq < Double.MAX_VALUE) {
                val dLat = when {
                    point.latitude < block.minLat -> (block.minLat - point.latitude) * METERS_PER_DEG_LAT
                    point.latitude > block.maxLat -> (point.latitude - block.maxLat) * METERS_PER_DEG_LAT
                    else -> 0.0
                }
                val dLon = when {
                    point.longitude < block.minLon -> (block.minLon - point.longitude) * block.minCosLat
                    point.longitude > block.maxLon -> (point.longitude - block.maxLon) * block.minCosLat
                    else -> 0.0
                }
                if (dLat * dLat + dLon * dLon >= bestDistSq) continue
            }

            for (i in block.startIndex until block.endExclusive) {
                val segment = segments[i]
                val px = point.longitude * segment.lonScaleMeters
                val t = if (segment.invLengthSq == 0.0) {
                    0.0
                } else {
                    (((px - segment.ax) * segment.abx + (py - segment.ay) * segment.aby) * segment.invLengthSq)
                        .coerceIn(0.0, 1.0)
                }
                val dx = px - (segment.ax + t * segment.abx)
                val dy = py - (segment.ay + t * segment.aby)
                val distSq = dx * dx + dy * dy
                if (distSq < bestDistSq) {
                    bestDistSq = distSq
                    bestSegment = segment
                    bestT = t
                }
            }
        }
        return Projection(
            point = LatLngPoint(
                latitude = bestSegment.start.latitude + bestT * (bestSegment.end.latitude - bestSegment.start.latitude),
                longitude = bestSegment.start.longitude + bestT * (bestSegment.end.longitude - bestSegment.start.longitude)
            ),
            cumulativeMeters = bestSegment.startCumulativeMeters + bestT * bestSegment.lengthMeters,
            distanceToRouteMeters = sqrt(bestDistSq),
            bearingDegrees = bestSegment.bearingDegrees
        )
    }

    private fun pointAtDistance(segments: List<Segment>, targetMeters: Double): PointOnRoute {
        val clamped = targetMeters.coerceAtLeast(0.0)
        var lo = 0
        var hi = segments.lastIndex
        while (lo < hi) {
            val mid = (lo + hi + 1) ushr 1
            if (segments[mid].startCumulativeMeters <= clamped) {
                lo = mid
            } else {
                hi = mid - 1
            }
        }
        val segment = segments[lo]
        val offsetInSeg = clamped - segment.startCumulativeMeters
        val t = if (segment.lengthMeters <= 0.0) 0.0 else (offsetInSeg / segment.lengthMeters).coerceIn(0.0, 1.0)
        return PointOnRoute(
            point = LatLngPoint(
                latitude = segment.start.latitude + t * (segment.end.latitude - segment.start.latitude),
                longitude = segment.start.longitude + t * (segment.end.longitude - segment.start.longitude)
            ),
            bearingDegrees = segment.bearingDegrees
        )
    }
}
