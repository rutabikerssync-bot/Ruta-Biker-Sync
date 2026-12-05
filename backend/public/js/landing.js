/**
 * RUTA BIKER SYNC — Landing Page Interactive Controller
 * - Mobile responsive navigation drawer
 * - Dynamic APK release version from /app-release.json
 * - Click-to-play WebP video poster cards (0 video bytes on initial load)
 * - HiDPI DPR-scaled BLE Mesh Canvas paused when off-screen or hidden, honoring prefers-reduced-motion
 * - Native accessible FAQ accordion (<button aria-expanded>)
 * - Safe DOM-only live public rides feed
 */

import { clearEl, el, safeHttpUrl } from './lib/dom.js';

const MAX_PACKETS = 24;
const MAX_WAVES = 16;
const DRAWER_FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

function initMobileDrawer() {
  const toggleBtn = document.getElementById('btnMobileMenu');
  const closeBtn = document.getElementById('btnCloseMobileMenu');
  const drawer = document.getElementById('mobileDrawer');
  const backdrop = document.getElementById('mobileDrawerBackdrop');
  if (!toggleBtn || !drawer) return;

  const setOpen = (open, { restoreFocus = true } = {}) => {
    drawer.hidden = !open;
    if (backdrop) backdrop.hidden = !open;
    toggleBtn.setAttribute('aria-expanded', String(open));
    document.body.style.overflow = open ? 'hidden' : '';
    if (open) {
      closeBtn?.focus();
    } else if (restoreFocus) {
      toggleBtn.focus();
    }
  };

  toggleBtn.addEventListener('click', () => setOpen(drawer.hidden));
  closeBtn?.addEventListener('click', () => setOpen(false, { restoreFocus: true }));
  backdrop?.addEventListener('click', () => setOpen(false, { restoreFocus: true }));

  drawer.addEventListener('click', (event) => {
    if (event.target.closest('a')) setOpen(false, { restoreFocus: false });
  });

  drawer.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || drawer.hidden) return;
    const focusables = Array.from(drawer.querySelectorAll(DRAWER_FOCUSABLE)).filter((elNode) => !elNode.hidden);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !drawer.hidden) setOpen(false, { restoreFocus: true });
  });
}

async function initReleaseVersion() {
  const btn = document.getElementById('btnDirectApk');
  const notesEl = document.getElementById('apkReleaseNotes');
  if (!btn) return;

  try {
    const res = await fetch('/app-release.json', { headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const release = await res.json();
    const version = typeof release?.versionName === 'string' ? release.versionName.trim() : '';
    const apkFile = typeof release?.apkFile === 'string' ? release.apkFile.trim() : '';

    if (version) {
      btn.textContent = `📥 Descargar APK ${version} (Canal Directo)`;
      btn.dataset.releaseVersion = version;
    }
    if (apkFile && /^[a-zA-Z0-9._-]+\.apk$/.test(apkFile)) {
      btn.href = `/downloads/${encodeURIComponent(apkFile)}`;
    }
    if (notesEl && typeof release?.releaseNotes === 'string' && release.releaseNotes.trim()) {
      notesEl.textContent = release.releaseNotes.trim();
    }
  } catch {
    // Keep default fallback CTA label
  }
}

function initVideoPosters() {
  const wraps = document.querySelectorAll('.video-poster-wrap[data-video-src]');
  for (const wrap of wraps) {
    const playBtn = wrap.querySelector('.video-play-btn');
    if (!playBtn) continue;

    playBtn.addEventListener('click', () => {
      const src = wrap.dataset.videoSrc;
      const title = wrap.dataset.videoTitle || 'Demo de Ruta Biker Sync';
      if (!src || !src.startsWith('./videos/')) return;

      const video = el('video', {
        className: 'video-frame',
        controls: true,
        autoplay: true,
        playsinline: true,
        preload: 'none',
        'aria-label': title
      }, [
        el('source', { src, type: 'video/mp4' })
      ]);

      clearEl(wrap);
      wrap.appendChild(video);
      video.play().catch(() => {});
    });
  }
}

function initFaqAccordion() {
  const buttons = Array.from(document.querySelectorAll('.faq-question'));
  for (const btn of buttons) {
    btn.addEventListener('click', () => {
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      for (const other of buttons) {
        const panelId = other.getAttribute('aria-controls');
        const panel = panelId ? document.getElementById(panelId) : null;
        const nextState = other === btn ? !expanded : false;
        other.setAttribute('aria-expanded', String(nextState));
        if (panel) panel.hidden = !nextState;
      }
    });
  }
}

function initMeshSimulator() {
  const canvas = document.getElementById('meshCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const statusEl = document.getElementById('simStatusText');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let logicalW = 600;
  let logicalH = 320;
  let rafId = null;
  let heartbeatTimer = null;
  let isVisible = true;

  function resize() {
    const parent = canvas.parentElement;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    logicalW = Math.max(280, parent?.clientWidth || 600);
    logicalH = Math.max(240, parent?.clientHeight || 320);
    canvas.width = Math.round(logicalW * dpr);
    canvas.height = Math.round(logicalH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (reducedMotion || !isVisible) drawFrame(false);
  }

  function roadPoint(t, w, h) {
    const p0 = { x: 0, y: h * 0.72 };
    const p1 = { x: w * 0.32, y: h * 0.84 };
    const p2 = { x: w * 0.66, y: h * 0.18 };
    const p3 = { x: w, y: h * 0.34 };
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    const x = uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x;
    const y = uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y;
    const dx = 3 * uu * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * tt * (p3.x - p2.x);
    const dy = 3 * uu * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * tt * (p3.y - p2.y);
    const len = Math.hypot(dx, dy) || 1;
    return { x, y, nx: -dy / len, ny: dx / len };
  }

  const nodes = [
    { id: 'Barredora', role: 'BARREDORA', baseT: 0.14, lane: -10, phase: 0.0, color: '#fbbf24', baseColor: '#fbbf24', baseRole: 'BARREDORA', x: 0, y: 0, pulse: 0 },
    { id: 'Escolta', role: 'MIEMBRO', baseT: 0.32, lane: 10, phase: 1.2, color: '#38bdf8', baseColor: '#38bdf8', baseRole: 'MIEMBRO', x: 0, y: 0, pulse: 0 },
    { id: 'Sargento', role: 'SARGENTO', baseT: 0.50, lane: -10, phase: 2.4, color: '#38bdf8', baseColor: '#38bdf8', baseRole: 'SARGENTO', x: 0, y: 0, pulse: 0 },
    { id: 'Capitán', role: 'CAPITÁN', baseT: 0.68, lane: 10, phase: 3.6, color: '#34d399', baseColor: '#34d399', baseRole: 'CAPITÁN', x: 0, y: 0, pulse: 0 },
    { id: 'Líder (Águila)', role: 'LÍDER', baseT: 0.86, lane: -6, phase: 4.8, color: '#e5b869', baseColor: '#e5b869', baseRole: 'LÍDER', x: 0, y: 0, pulse: 0 }
  ];

  let packets = [];
  let waves = [];
  let roadDashOffset = 0;
  let tick = 0;

  function emitPacket(fromNode, toNode, color = '#34d399', speed = 0.045) {
    if (packets.length >= MAX_PACKETS) packets.shift();
    packets.push({ from: fromNode, to: toNode, progress: 0, speed, color });
  }

  function emitWave(node, color) {
    if (waves.length >= MAX_WAVES) waves.shift();
    waves.push({ x: node.x, y: node.y, r: 12, maxR: 72, color, alpha: 0.85 });
  }

  function drawFrame(advance) {
    if (advance) {
      tick += 0.025;
      roadDashOffset -= 1.6;
    }
    const w = logicalW;
    const h = logicalH;
    ctx.clearRect(0, 0, w, h);

    // Subtle topographic grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)';
    ctx.lineWidth = 1;
    for (let gx = 40; gx < w; gx += 60) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let gy = 40; gy < h; gy += 60) {
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    // Road curve
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, h * 0.72);
    ctx.bezierCurveTo(w * 0.32, h * 0.84, w * 0.66, h * 0.18, w, h * 0.34);
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.88)';
    ctx.lineWidth = 52;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, h * 0.72);
    ctx.bezierCurveTo(w * 0.32, h * 0.84, w * 0.66, h * 0.18, w, h * 0.34);
    ctx.strokeStyle = 'rgba(229, 184, 105, 0.38)';
    ctx.lineWidth = 2;
    ctx.setLineDash([16, 18]);
    ctx.lineDashOffset = roadDashOffset;
    ctx.stroke();
    ctx.restore();

    // Update node positions
    for (const n of nodes) {
      const offset = reducedMotion ? 0 : Math.sin(tick + n.phase) * 0.015;
      const t = Math.max(0.08, Math.min(0.92, n.baseT + offset));
      const pt = roadPoint(t, w, h);
      n.x = pt.x + pt.nx * n.lane;
      n.y = pt.y + pt.ny * n.lane;
      if (advance && n.pulse > 0) n.pulse = Math.max(0, n.pulse - 0.03);
    }

    // BLE links
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 5]);
      ctx.lineDashOffset = -tick * 12;
      ctx.stroke();
      ctx.restore();
    }

    // Waves
    waves = waves.filter((wv) => {
      if (advance) {
        wv.r += 1.6;
        wv.alpha -= 0.02;
      }
      if (wv.alpha <= 0) return false;
      ctx.beginPath();
      ctx.arc(wv.x, wv.y, wv.r, 0, Math.PI * 2);
      ctx.strokeStyle = wv.color;
      ctx.globalAlpha = Math.max(0, wv.alpha);
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.globalAlpha = 1;
      return wv.r < wv.maxR;
    });

    // Packets
    packets = packets.filter((p) => {
      if (advance) p.progress += p.speed;
      const curX = p.from.x + (p.to.x - p.from.x) * p.progress;
      const curY = p.from.y + (p.to.y - p.from.y) * p.progress;
      ctx.beginPath();
      ctx.arc(curX, curY, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
      if (p.progress >= 1) {
        p.to.pulse = 1;
        return false;
      }
      return true;
    });

    // Nodes
    for (const n of nodes) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, 32 + n.pulse * 8, 0, Math.PI * 2);
      ctx.fillStyle = n.pulse > 0 ? 'rgba(52, 211, 153, 0.14)' : 'rgba(200, 109, 59, 0.07)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(n.x, n.y, 11, 0, Math.PI * 2);
      ctx.fillStyle = n.color;
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = '700 11px Outfit, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(n.role, n.x, n.y - 18);

      ctx.font = '10px Inter, sans-serif';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.85)';
      ctx.fillText(n.id, n.x, n.y + 24);
    }
  }

  function stopLoop() {
    if (rafId != null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (heartbeatTimer != null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function startLoop() {
    if (reducedMotion || !isVisible || document.hidden) return;
    if (heartbeatTimer == null) {
      heartbeatTimer = setInterval(() => {
        if (!isVisible || document.hidden) return;
        const idx = Math.floor(Math.random() * (nodes.length - 1));
        const forward = Math.random() > 0.35;
        emitPacket(forward ? nodes[idx] : nodes[idx + 1], forward ? nodes[idx + 1] : nodes[idx], '#34d399', 0.045);
      }, 650);
    }
    if (rafId == null) {
      const step = () => {
        if (!isVisible || document.hidden) {
          stopLoop();
          return;
        }
        drawFrame(true);
        rafId = requestAnimationFrame(step);
      };
      rafId = requestAnimationFrame(step);
    }
  }

  resize();
  window.addEventListener('resize', resize);

  if (reducedMotion) {
    drawFrame(false);
  } else {
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver((entries) => {
        isVisible = Boolean(entries[0]?.isIntersecting);
        if (isVisible && !document.hidden) startLoop();
        else stopLoop();
      }, { threshold: 0.05 });
      observer.observe(canvas);
    }
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) stopLoop();
      else if (isVisible) startLoop();
    });
    startLoop();
  }

  document.getElementById('btnSimulateSos')?.addEventListener('click', () => {
    const tail = nodes[0];
    tail.color = '#fb7185';
    tail.role = '🚨 SOS';
    emitWave(tail, '#fb7185');
    if (statusEl) statusEl.textContent = '🚨 Alerta SOS en Barredora → saltando malla BLE hacia el Líder…';
    if (reducedMotion) drawFrame(false);

    for (let i = 0; i < nodes.length - 1; i++) {
      setTimeout(() => {
        emitPacket(nodes[i], nodes[i + 1], '#fb7185', 0.06);
        if (i === nodes.length - 2) {
          setTimeout(() => {
            emitWave(nodes[nodes.length - 1], '#fb7185');
            if (statusEl) statusEl.textContent = '✅ SOS + Ficha Médica recibidos por Líder (4 saltos · ~60 ms)';
          }, 250);
        }
      }, i * 180);
    }

    setTimeout(() => {
      tail.color = tail.baseColor;
      tail.role = tail.baseRole;
      if (statusEl) statusEl.textContent = '● 5 Nodos Conectados en Formación (Hop-to-Hop)';
      if (reducedMotion) drawFrame(false);
    }, 4200);
  });

  document.getElementById('btnSimulatePtt')?.addEventListener('click', () => {
    const leader = nodes[nodes.length - 1];
    leader.role = '🎙️ HABLANDO';
    emitWave(leader, '#e5b869');
    if (statusEl) statusEl.textContent = '🎙️ Voz PTT cifrada (Opus/GATT) transmitida por Líder a todo el convoy…';
    if (reducedMotion) drawFrame(false);

    for (let i = nodes.length - 1; i > 0; i--) {
      setTimeout(() => {
        emitPacket(nodes[i], nodes[i - 1], '#e5b869', 0.055);
      }, (nodes.length - 1 - i) * 140);
    }

    setTimeout(() => {
      leader.role = leader.baseRole;
      if (statusEl) statusEl.textContent = '● 5 Nodos Conectados en Formación (Hop-to-Hop)';
      if (reducedMotion) drawFrame(false);
    }, 3200);
  });
}

function initPublicRidesFeed() {
  const grid = document.getElementById('publicRidesGrid');
  const filterBar = document.getElementById('publicRidesCountryFilter');
  if (!grid) return;

  let activeCountry = '';

  const formatCountry = (code) => {
    const iso = String(code || '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(iso)) return '';
    const flag = String.fromCodePoint(...[...iso].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
    let name = iso;
    try {
      name = new Intl.DisplayNames(['es'], { type: 'region' }).of(iso) || iso;
    } catch {
      name = iso;
    }
    return `${flag} ${name}`;
  };

  const renderEmpty = (message) => {
    clearEl(grid);
    grid.appendChild(el('div', { className: 'public-ride-empty' }, [message]));
  };

  const renderFilters = (countries) => {
    if (!filterBar) return;
    clearEl(filterBar);
    if (!Array.isArray(countries) || countries.length === 0) return;

    const makeBtn = (label, code) =>
      el('button', {
        type: 'button',
        className: `public-country-pill${activeCountry === code ? ' is-active' : ''}`,
        onClick: () => {
          activeCountry = code;
          loadRides();
        }
      }, [label]);

    filterBar.appendChild(makeBtn('Todos los países', ''));
    for (const code of countries) {
      filterBar.appendChild(makeBtn(formatCountry(code), code));
    }
  };

  const loadRides = () => {
    const url = activeCountry
      ? `/rodadas?format=json&country=${encodeURIComponent(activeCountry)}`
      : '/rodadas?format=json';

    fetch(url, { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        renderFilters(data?.countries);
        const rides = Array.isArray(data?.rides) ? data.rides.slice(0, 6) : [];
        if (rides.length === 0) {
          renderEmpty(
            `Todavía no hay rodadas públicas activas${activeCountry ? ` en ${formatCountry(activeCountry)}` : ''}. Crea una rodada en tu club desde la app Android y activa «Compartir rodada públicamente en la web» para que aparezca aquí.`
          );
          return;
        }

        clearEl(grid);
        for (const ride of rides) {
          const metaChildren = [];
          const routeText = [ride.meetingPointName || ride.meetingPoint, ride.destinationName || ride.destination]
            .filter(Boolean)
            .join(' → ');
          if (routeText) metaChildren.push(el('span', {}, [`📍 ${routeText}`]));
          const km = ride.estimatedDistanceKm ?? ride.distanceKm;
          if (km != null) metaChildren.push(el('span', { className: 'tabular-nums' }, [`🛣️ ${km} km`]));
          if (ride.startsAt) {
            const date = new Date(ride.startsAt);
            if (!Number.isNaN(date.getTime())) {
              metaChildren.push(
                el('span', { className: 'tabular-nums' }, [
                  `📅 ${date.toLocaleDateString('es-MX', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
                ])
              );
            }
          }

          grid.appendChild(
            el('article', { className: 'public-ride-card' }, [
              el('span', { className: 'public-ride-badge' }, [
                ride.countryCode ? `RODADA ABIERTA · ${formatCountry(ride.countryCode)}` : 'RODADA ABIERTA'
              ]),
              el('h3', {}, [ride.title || 'Rodada de Motoclub']),
              el('p', { className: 'public-ride-club' }, [ride.clubName || 'Motoclub']),
              el('div', { className: 'public-ride-meta' }, metaChildren),
              el('a', {
                className: 'public-ride-link',
                href: safeHttpUrl(ride.url) || `/rodadas/${encodeURIComponent(String(ride.slug || ''))}`
              }, ['Ver recorrido y unirme →'])
            ])
          );
        }
      })
      .catch(() => {
        renderEmpty('No se pudieron cargar las rodadas en este momento. Visita /rodadas para ver la cartelera.');
      });
  };

  loadRides();
}

document.addEventListener('DOMContentLoaded', () => {
  initMobileDrawer();
  initReleaseVersion();
  initVideoPosters();
  initFaqAccordion();
  initMeshSimulator();
  initPublicRidesFeed();
});
