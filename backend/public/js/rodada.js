// Rodadas Abiertas — mapa informativo (MapLibre GL JS + OpenStreetMap) y alta de solicitudes.
// NUNCA solicita geolocalización ni muestra posiciones GPS en vivo.
import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.20.0/dist/maplibre-gl.mjs';

const data = JSON.parse(document.getElementById('rideData')?.textContent ?? '{}');

function collectLineCoords(value, found = []) {
  if (!value || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    if (
      value.length >= 2 &&
      typeof value[0] === 'number' &&
      typeof value[1] === 'number' &&
      Number.isFinite(value[0]) &&
      Number.isFinite(value[1])
    ) {
      found.push([value[0], value[1]]);
    } else {
      for (const item of value) collectLineCoords(item, found);
    }
    return found;
  }
  if (typeof value.type === 'string' && value.type.toLowerCase().includes('linestring')) {
    collectLineCoords(value.coordinates, found);
    return found;
  }
  for (const key of ['features', 'geometry', 'coordinates', 'geometries']) {
    if (value[key]) collectLineCoords(value[key], found);
  }
  return found;
}

function normalizeCoord(point) {
  const lon = Number(point?.lon ?? point?.longitude ?? point?.lng ?? point?.x);
  const lat = Number(point?.lat ?? point?.latitude ?? point?.y);
  return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null;
}

function initMap() {
  const container = document.getElementById('rideMap');
  if (!container) return;

  const geoCoords = collectLineCoords(data.routeGeojson);
  const stops = Array.isArray(data.stops) ? data.stops : [];
  const stopCoords = stops.map(normalizeCoord).filter(Boolean);
  const namedStopCoords = stops
    .filter((stop) => Boolean(stop?.name || stop?.title || stop?.label))
    .map(normalizeCoord)
    .filter(Boolean);
  const coords = geoCoords.length >= 2 ? geoCoords : stopCoords;

  if (coords.length < 2) {
    container.textContent = 'El organizador aún no ha publicado coordenadas del recorrido. La salida y el destino se indican arriba.';
    container.style.padding = '20px';
    container.style.color = 'var(--text-muted)';
    return;
  }

  const routeData = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: coords }
  };

  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      sources: {
        osm: {
          type: 'raster',
          tiles: [
            'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png',
            'https://b.tile.openstreetmap.org/{z}/{x}/{y}.png',
            'https://c.tile.openstreetmap.org/{z}/{x}/{y}.png'
          ],
          tileSize: 256,
          maxzoom: 19,
          attribution: '© OpenStreetMap contributors'
        },
        ride: { type: 'geojson', data: routeData }
      },
      layers: [
        { id: 'background', type: 'background', paint: { 'background-color': '#0b0e14' } },
        { id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-opacity': 0.82 } },
        {
          id: 'ride-line',
          type: 'line',
          source: 'ride',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#e08350', 'line-width': 4, 'line-opacity': 0.95 }
        }
      ]
    },
    center: coords[0],
    zoom: 12,
    attributionControl: true
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

  const marker = (coordinate, color, label) => {
    const element = document.createElement('div');
    element.className = 'ride-map-marker';
    element.style.background = color;
    element.textContent = label;
    new maplibregl.Marker({ element }).setLngLat(coordinate).addTo(map);
  };

  marker(coords[0], '#10b981', 'S');
  marker(coords[coords.length - 1], '#e08350', 'D');
  for (const coordinate of namedStopCoords) marker(coordinate, '#e5b869', '•');

  const bounds = coords.reduce(
    (acc, coordinate) => acc.extend(coordinate),
    new maplibregl.LngLatBounds(coords[0], coords[0])
  );
  map.fitBounds(bounds, { padding: 60, maxZoom: 14, duration: 0 });
}

function initJoinForm() {
  const form = document.getElementById('joinForm');
  if (!form) return;
  const status = document.getElementById('joinStatus');
  const button = form.querySelector('button[type="submit"]');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!status || !button) return;
    status.textContent = 'Enviando solicitud…';
    status.removeAttribute('data-state');
    button.disabled = true;
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          riderName: form.riderName.value.trim(),
          bikeModel: form.bikeModel.value.trim() || null,
          contactChannel: form.contactChannel.value.trim()
        })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message ?? result.error ?? 'No se pudo enviar la solicitud');
      status.dataset.state = 'ok';
      status.textContent = result.message ?? 'Solicitud enviada. El capitán la revisará.';
      form.reset();
    } catch (error) {
      status.dataset.state = 'error';
      status.textContent = error instanceof Error ? error.message : 'No se pudo enviar la solicitud';
    } finally {
      button.disabled = false;
    }
  });
}

initMap();
initJoinForm();
