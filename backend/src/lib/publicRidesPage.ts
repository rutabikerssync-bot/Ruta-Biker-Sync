import {
  escapeHtml,
  jsonForScript,
  type PublicRideCard,
  type PublicRideClubView,
  type PublicRideProjection
} from './publicRides.js';

const SITE_URL = 'https://ruta-biker-sync.onrender.com';

interface PageOptions {
  title: string;
  description: string;
  canonical: string;
  body: string;
  scripts?: string;
}

function page({ title, description, canonical, body, scripts = '' }: PageOptions): string {
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="index, follow, max-image-preview:large">
  <link rel="canonical" href="${escapeHtml(canonical)}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${escapeHtml(canonical)}">
  <meta property="og:image" content="${SITE_URL}/images/logo-patch.webp">
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
  <link rel="icon" type="image/png" sizes="16x16" href="/favicon-16x16.png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/site.webmanifest">
  <meta name="theme-color" content="#07090e">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/css/landing.css?v=20261129_3">
  <link rel="stylesheet" href="https://unpkg.com/maplibre-gl@6.20.0/dist/maplibre-gl.css">
  <link rel="stylesheet" href="/css/rodadas.css?v=20261129_3">
</head>
<body class="rodadas-page">
  <header class="site-header">
    <div class="container nav-container">
      <a href="/" class="brand-link">
        <img src="/images/logo-patch.webp" alt="Ruta Biker Sync" class="brand-logo-img">
        <div class="brand-text">
          <h1>RUTA BIKER <span>SYNC</span></h1>
          <div class="brand-badge">● RODADAS ABIERTAS</div>
        </div>
      </a>
      <nav><ul class="nav-links">
        <li><a href="/rodadas">Cartelera</a></li>
        <li><a href="/#pricing">Beta Gratis</a></li>
        <li><a href="/">Volver al inicio</a></li>
      </ul></nav>
    </div>
  </header>
  <main class="container rodadas-main">${body}</main>
  <footer class="site-footer">
    <div class="container">
      <div class="footer-grid">
        <div class="footer-brand">
          <div class="brand-link">
            <div class="brand-logo-icon" style="width: 36px; height: 36px; font-size: 18px;">🏍️</div>
            <strong style="color: #fff; font-size: 18px; font-family: var(--font-heading);">
              RUTA BIKER <span style="color: var(--copper-heritage);">SYNC</span>
            </strong>
          </div>
          <p>
            Plataforma local-first de conectividad para motociclistas. Navegación, radio mesh, seguridad médica y administración de clubes.
          </p>
        </div>

        <div class="footer-col">
          <h4>Producto</h4>
          <ul>
            <li><a href="/#features">Red Mesh Off-Grid</a></li>
            <li><a href="/#features">Planificador de Rutas</a></li>
            <li><a href="/rodadas">Rodadas Abiertas</a></li>
            <li><a href="/#simulator">Simulador en Vivo</a></li>
            <li><a href="/#pricing">Planes para Clubes</a></li>
          </ul>
        </div>

        <div class="footer-col">
          <h4>Seguridad & Ley</h4>
          <ul>
            <li><a href="/#safety">Bóveda Shamir SOS</a></li>
            <li><a href="/privacy.html">Privacidad Local-First</a></li>
            <li><a href="/terms.html">Términos de Convivencia</a></li>
            <li><a href="/privacy.html#derechos">Cumplimiento RGPD / LGPD</a></li>
            <li><a href="/account-deletion.html">Eliminar cuenta y datos</a></li>
          </ul>
        </div>

        <div class="footer-col">
          <h4>Gestión & Soporte</h4>
          <ul>
            <li><a href="/#tutorial">Cómo Descargar e Instalar</a></li>
            <li><a href="/#pricing">Beta Abierta Fundadores</a></li>
            <li><a href="/terms.html">Reglas y Convivencia</a></li>
            <li><a href="/#faq">Soporte Técnico</a></li>
          </ul>
        </div>
      </div>

      <div class="footer-bottom">
        <div>&copy; 2026 Ruta Biker Sync. Todos los derechos reservados. Diseñado por y para moteros.</div>
        <div>Nodo Central Operativo · Hecho con orgullo motero</div>
      </div>
    </div>
  </footer>
  ${scripts}
</body>
</html>`;
}

function formatDate(value: unknown): string {
  if (!value) return 'Fecha por confirmar';
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return 'Fecha por confirmar';
  return new Intl.DateTimeFormat('es', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  }).format(date);
}

function formatCountryLabel(code: unknown): string {
  const iso = String(code ?? '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(iso)) return '';
  const flag = String.fromCodePoint(...[...iso].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
  let name = iso;
  try {
    const displayNames = new Intl.DisplayNames(['es'], { type: 'region' });
    name = displayNames.of(iso) ?? iso;
  } catch {
    name = iso;
  }
  return `${flag} ${name}`;
}

function cardHtml(ride: PublicRideCard): string {
  const url = `/rodadas/${encodeURIComponent(String(ride.slug))}`;
  const countryLabel = formatCountryLabel(ride.countryCode);
  return `<a class="ride-card" href="${escapeHtml(url)}">
    <span class="ride-card__club">${escapeHtml(ride.clubName)}${countryLabel ? ` · ${escapeHtml(countryLabel)}` : ''}</span>
    <h3>${escapeHtml(ride.title)}</h3>
    <p class="ride-card__date">${escapeHtml(formatDate(ride.startsAt))}</p>
    <p>${escapeHtml(ride.meetingPointName ?? 'Punto de encuentro por definir')} → ${escapeHtml(ride.destinationName ?? 'Destino por definir')}</p>
    ${ride.estimatedDistanceKm != null ? `<span class="ride-chip">${escapeHtml(ride.estimatedDistanceKm)} km</span>` : ''}
  </a>`;
}

export function renderRidesBoardHtml(
  rides: readonly PublicRideCard[],
  options: { countries?: string[]; selectedCountry?: string | null } = {}
): string {
  const countries = options.countries ?? [];
  const selectedCountry = options.selectedCountry ?? null;
  const filterBar = countries.length
    ? `<nav class="ride-country-filters" aria-label="Filtrar rodadas por país">
        <a class="ride-filter-pill ${!selectedCountry ? 'is-active' : ''}" href="/rodadas">Todos los países</a>
        ${countries.map((code) => {
          const active = selectedCountry === code ? 'is-active' : '';
          return `<a class="ride-filter-pill ${active}" href="/rodadas?country=${encodeURIComponent(code)}">${escapeHtml(formatCountryLabel(code))}</a>`;
        }).join('')}
      </nav>`
    : '';
  const cards = rides.length
    ? `<div class="ride-grid">${rides.map(cardHtml).join('')}</div>`
    : `<p class="ride-empty">Todavía no hay rodadas publicadas${selectedCountry ? ` para ${escapeHtml(formatCountryLabel(selectedCountry))}` : ' en la cartelera'}. Las rodadas se crean desde la app Android y el capitán decide compartirlas aquí.</p>`;
  return page({
    title: 'Rodadas Abiertas — Ruta Biker Sync',
    description: 'Cartelera pública de rodadas de motoclubes: recorrido, paradas, redes del club y punto de encuentro.',
    canonical: `${SITE_URL}/rodadas`,
    body: `<section class="ride-hero">
      <span class="ride-eyebrow">CARTELERA PÚBLICA</span>
      <h2>Rodadas Abiertas</h2>
      <p>Elige una rodada, revisa el recorrido y solicita tu lugar. No mostramos posiciones GPS en vivo, teléfonos ni correos.</p>
      ${filterBar}
    </section>
    <section>${cards}</section>`
  });
}

function isSafeHttpUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

function socialLinks(club: Partial<PublicRideClubView>): string {
  const candidates: Array<[string, string | null | undefined, string]> = [
    ['Facebook', club.facebookUrl, 'f'],
    ['Instagram', club.instagramUrl, 'ig'],
    ['WhatsApp', club.whatsappGroupUrl, 'wa']
  ];
  const links: Array<[string, string, string]> = [];
  for (const [label, url, code] of candidates) {
    if (isSafeHttpUrl(url)) {
      links.push([label, url.trim(), code]);
    }
  }
  if (links.length === 0) return '<p class="ride-muted">El club aún no ha publicado sus redes.</p>';
  return `<ul class="ride-socials">${links.map(([label, url, code]) =>
    `<li><a href="${escapeHtml(url)}" rel="noopener noreferrer" target="_blank"><span class="ride-social-icon">${code}</span>${escapeHtml(label)}</a></li>`
  ).join('')}</ul>`;
}

export function renderRideDetailHtml(ride: PublicRideProjection): string {
  const canonical = `${SITE_URL}/rodadas/${encodeURIComponent(String(ride.slug))}`;
  const club = ride.club ?? {};
  const captain = ride.captain ?? {};
  const chips = [
    ride.estimatedDistanceKm != null ? `${ride.estimatedDistanceKm} km` : null,
    ride.estimatedDurationMin != null ? `${ride.estimatedDurationMin} min` : null,
    ride.difficulty ? String(ride.difficulty) : null
  ].filter(Boolean);
  interface PublicStopLike {
    name?: string | null;
    title?: string | null;
    label?: string | null;
  }
  interface PublicParticipantLike {
    alias?: string | null;
  }
  const participants = Array.isArray(ride.confirmedParticipants)
    ? (ride.confirmedParticipants as PublicParticipantLike[])
    : [];
  const namedStops = Array.isArray(ride.stops)
    ? (ride.stops as PublicStopLike[]).filter((stop) => Boolean(stop?.name || stop?.title || stop?.label))
    : [];
  const body = `<article class="ride-detail">
    <a class="ride-back" href="/rodadas">← Volver a la cartelera</a>
    <section class="ride-hero ride-hero--detail">
      <span class="ride-eyebrow">${escapeHtml(club.name)}</span>
      <h2>${escapeHtml(ride.title)}</h2>
      <p class="ride-date">${escapeHtml(formatDate(ride.startsAt))}</p>
      <div class="ride-chips">${chips.map((chip) => `<span class="ride-chip">${escapeHtml(chip)}</span>`).join('')}</div>
      <p class="ride-muted">Capitán: <strong>${escapeHtml(captain.alias)}</strong></p>
      ${ride.description ? `<p class="ride-description">${escapeHtml(ride.description)}</p>` : ''}
    </section>

    <section class="ride-map-section">
      <h3>Recorrido y paradas</h3>
      <div id="rideMap" class="ride-map" role="img" aria-label="Mapa del recorrido de la rodada"></div>
      <p class="ride-muted">Mapa con fines informativos. Nunca muestra posiciones GPS en vivo.</p>
    </section>

    <div class="ride-columns">
      <section class="ride-panel">
        <h3>Salida y destino</h3>
        <p><span class="ride-dot ride-dot--green"></span>${escapeHtml(ride.meetingPointName ?? 'Punto de encuentro por definir')}</p>
        <p><span class="ride-dot ride-dot--orange"></span>${escapeHtml(ride.destinationName ?? 'Destino por definir')}</p>
        ${namedStops.length ? `<h4>Paradas</h4><ol class="ride-stops">${namedStops.map((stop) =>
          `<li>${escapeHtml(stop?.name || stop?.title || stop?.label)}</li>`
        ).join('')}</ol>` : ''}
        ${ride.maxParticipants != null ? `<p class="ride-muted">Cupo máximo: ${escapeHtml(ride.maxParticipants)}</p>` : ''}
        ${ride.requirements ? `<h4>Requisitos</h4><p>${escapeHtml(ride.requirements)}</p>` : ''}
      </section>
      <section class="ride-panel">
        <h3>Redes del club</h3>
        ${socialLinks(club)}
        <h4>Participantes confirmados</h4>
        ${participants.length
          ? `<ul class="ride-participants">${participants.map((p) => `<li>${escapeHtml(p?.alias ?? 'Biker')}</li>`).join('')}</ul>`
          : '<p class="ride-muted">Aún no hay participantes confirmados.</p>'}
      </section>
    </div>

    <section class="ride-join">
      <h3>¿Quieres unirte a esta rodada?</h3>
      <p class="ride-muted">Tu solicitud queda pendiente hasta que el capitán la revise. No publicamos tu correo ni tu teléfono.</p>
      <form id="joinForm" method="post" action="${escapeHtml(ride.joinPath)}">
        <label>Nombre del piloto
          <input name="riderName" required minlength="3" maxlength="120" autocomplete="name">
        </label>
        <label>Moto (opcional)
          <input name="bikeModel" maxlength="120" placeholder="Ej. Yamaha MT-09">
        </label>
        <label>Canal de contacto para el capitán
          <input name="contactChannel" required minlength="3" maxlength="500" placeholder="Enlace o usuario de redes sociales">
        </label>
        <label class="ride-consent">
          <input type="checkbox" name="isAdultConfirmed" required>
          <span>Confirmo que soy mayor de 18 años y poseo capacidad legal para participar en rodadas.</span>
        </label>
        <label class="ride-consent">
          <input type="checkbox" name="acceptTerms" required>
          <span>Acepto la <a href="/privacy.html" target="_blank" rel="noopener noreferrer">Política de Privacidad</a> y los <a href="/terms.html" target="_blank" rel="noopener noreferrer">Términos de Convivencia</a>, y autorizo compartir mi alias, moto y canal de contacto con el capitán organizador.</span>
        </label>
        <button type="submit" class="btn btn-primary">Quiero unirme a esta rodada</button>
        <p id="joinStatus" role="status" aria-live="polite"></p>
      </form>
    </section>
  </article>`;

  return page({
    title: `${ride.title} · ${club.name} — Ruta Biker Sync`,
    description: `Rodada abierta de ${club.name}: ${ride.meetingPointName ?? 'punto de encuentro'} → ${ride.destinationName ?? 'destino'}. Recorrido, paradas y redes del club.`,
    canonical,
    body,
    scripts: `<script type="application/json" id="rideData">${jsonForScript(ride)}</script>
<script type="module" src="/js/rodada.js?v=20261129_6"></script>`
  });
}
