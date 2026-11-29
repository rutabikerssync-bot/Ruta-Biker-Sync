/**
 * RUTA BIKER SYNC — Lógica Interactiva de la Landing Page
 * Incluye:
 * 1. Simulador de Malla Bluetooth Off-Grid en Canvas
 * 2. Calculadora de Club & Suscripción en Tiempo Real
 * 3. Acordeón interactivo de Preguntas Frecuentes (FAQ)
 * 4. Animaciones de entrada al hacer scroll
 */

document.addEventListener('DOMContentLoaded', () => {
  initMeshSimulator();
  initPricingCalculator();
  initFaqAccordion();
  initPublicRidesFeed();
});

/* ==========================================================================
   1. SIMULADOR DE MALLA BLE EN TIEMPO REAL (CANVAS INTERACTIVO)
   ========================================================================== */
function initMeshSimulator() {
  const canvas = document.getElementById('meshCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const statusEl = document.getElementById('simStatusText');

  function resize() {
    canvas.width = canvas.parentElement.clientWidth;
    canvas.height = 340;
  }
  resize();
  window.addEventListener('resize', resize);

  // Curva Bézier de la carretera (de izquierda/cola hacia derecha/punta)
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
    // Tangente para desplazamiento en carril escalonado
    const dx = 3 * uu * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * tt * (p3.x - p2.x);
    const dy = 3 * uu * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * tt * (p3.y - p2.y);
    const len = Math.hypot(dx, dy) || 1;
    return { x, y, nx: -dy / len, ny: dx / len };
  }

  // Convoy en formación escalonada real sobre la vía (Barredora atrás → Líder en punta)
  const nodes = [
    { id: 'Barredora', role: 'BARREDORA', baseT: 0.14, lane: -10, phase: 0.0, color: '#f59e0b', baseColor: '#f59e0b', baseRole: 'BARREDORA', x: 0, y: 0, pulse: 0 },
    { id: 'Escolta', role: 'MIEMBRO', baseT: 0.32, lane: 10, phase: 1.2, color: '#38bdf8', baseColor: '#38bdf8', baseRole: 'MIEMBRO', x: 0, y: 0, pulse: 0 },
    { id: 'Sargento', role: 'SARGENTO', baseT: 0.50, lane: -10, phase: 2.4, color: '#38bdf8', baseColor: '#38bdf8', baseRole: 'SARGENTO', x: 0, y: 0, pulse: 0 },
    { id: 'Capitán', role: 'CAPITÁN', baseT: 0.68, lane: 10, phase: 3.6, color: '#10b981', baseColor: '#10b981', baseRole: 'CAPITÁN', x: 0, y: 0, pulse: 0 },
    { id: 'Líder (Águila)', role: 'LÍDER', baseT: 0.86, lane: -6, phase: 4.8, color: '#e5b869', baseColor: '#e5b869', baseRole: 'LÍDER', x: 0, y: 0, pulse: 0 }
  ];

  let packets = [];
  let waves = [];
  let roadDashOffset = 0;
  let tick = 0;

  function emitPacket(fromNode, toNode, color = '#34d399', speed = 0.045) {
    packets.push({
      from: fromNode,
      to: toNode,
      progress: 0,
      speed,
      color
    });
  }

  function emitWave(node, color) {
    waves.push({ x: node.x, y: node.y, r: 12, maxR: 72, color, alpha: 0.85 });
  }

  // Heartbeats periódicos en cadena BLE (cada 900 ms)
  setInterval(() => {
    if (nodes.length >= 2) {
      const idx = Math.floor(Math.random() * (nodes.length - 1));
      const forward = Math.random() > 0.35;
      const from = forward ? nodes[idx] : nodes[idx + 1];
      const to = forward ? nodes[idx + 1] : nodes[idx];
      emitPacket(from, to, '#34d399', 0.045);
    }
  }, 650);

  function animate() {
    tick += 0.025;
    roadDashOffset -= 1.6;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Grilla topográfica sutil
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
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

    // Dibujar asfalto de carretera con doble borde y línea central animada
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, h * 0.72);
    ctx.bezierCurveTo(w * 0.32, h * 0.84, w * 0.66, h * 0.18, w, h * 0.34);
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.85)';
    ctx.lineWidth = 54;
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.strokeStyle = 'rgba(200, 109, 59, 0.25)';
    ctx.lineWidth = 56;
    ctx.globalCompositeOperation = 'destination-over';
    ctx.stroke();
    ctx.restore();

    // Línea central discontinua en movimiento
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, h * 0.72);
    ctx.bezierCurveTo(w * 0.32, h * 0.84, w * 0.66, h * 0.18, w, h * 0.34);
    ctx.strokeStyle = 'rgba(229, 184, 105, 0.35)';
    ctx.lineWidth = 2;
    ctx.setLineDash([16, 18]);
    ctx.lineDashOffset = roadDashOffset;
    ctx.stroke();
    ctx.restore();

    // Actualizar posición de cada moto sobre la curva de la carretera
    nodes.forEach((n) => {
      const t = Math.max(0.08, Math.min(0.92, n.baseT + Math.sin(tick + n.phase) * 0.015));
      const pt = roadPoint(t, w, h);
      n.x = pt.x + pt.nx * n.lane;
      n.y = pt.y + pt.ny * n.lane;
      if (n.pulse > 0) n.pulse = Math.max(0, n.pulse - 0.03);
    });

    // Enlaces BLE/GATT entre motos vecinas en convoy
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 5]);
      ctx.lineDashOffset = -tick * 12;
      ctx.stroke();
      ctx.restore();
    }

    // Ondas expansivas (PTT o SOS)
    waves = waves.filter((wv) => {
      wv.r += 1.6;
      wv.alpha -= 0.02;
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

    // Paquetes BLE / Voz / SOS saltando entre nodos
    packets = packets.filter((p) => {
      p.progress += p.speed;
      const curX = p.from.x + (p.to.x - p.from.x) * p.progress;
      const curY = p.from.y + (p.to.y - p.from.y) * p.progress;

      ctx.beginPath();
      ctx.arc(curX, curY, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 10;
      ctx.fill();
      ctx.shadowBlur = 0;

      if (p.progress >= 1) {
        p.to.pulse = 1;
        return false;
      }
      return true;
    });

    // Dibujar nodos de las motos
    nodes.forEach((n) => {
      const px = n.x;
      const py = n.y;

      // Radio de alcance BLE
      ctx.beginPath();
      ctx.arc(px, py, 34 + n.pulse * 8, 0, Math.PI * 2);
      ctx.fillStyle = n.pulse > 0 ? 'rgba(16, 185, 129, 0.12)' : 'rgba(200, 109, 59, 0.06)';
      ctx.fill();

      // Círculo del piloto
      ctx.beginPath();
      ctx.arc(px, py, 11, 0, Math.PI * 2);
      ctx.fillStyle = n.color;
      ctx.shadowColor = n.color;
      ctx.shadowBlur = 12;
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Etiqueta del rol arriba
      ctx.font = '700 11px Outfit, sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(n.role, px, py - 18);

      // Nombre debajo
      ctx.font = '10px Inter, sans-serif';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.78)';
      ctx.fillText(n.id, px, py + 24);
    });

    requestAnimationFrame(animate);
  }

  animate();

  // Botón para simular caída SOS en la malla (4 saltos hasta el Líder)
  const btnSosTest = document.getElementById('btnSimulateSos');
  if (btnSosTest) {
    btnSosTest.addEventListener('click', () => {
      const tail = nodes[0];
      tail.color = '#ef4444';
      tail.role = '🚨 SOS';
      emitWave(tail, '#ef4444');
      if (statusEl) statusEl.textContent = '🚨 Alerta SOS en Barredora → saltando malla BLE hacia el Líder...';

      for (let i = 0; i < nodes.length - 1; i++) {
        setTimeout(() => {
          emitPacket(nodes[i], nodes[i + 1], '#ef4444', 0.06);
          if (i === nodes.length - 2) {
            setTimeout(() => {
              emitWave(nodes[nodes.length - 1], '#ef4444');
              if (statusEl) statusEl.textContent = '✅ SOS + Ficha Médica recibidos por Líder (4 saltos · ~60 ms)';
            }, 250);
          }
        }, i * 180);
      }

      setTimeout(() => {
        tail.color = tail.baseColor;
        tail.role = tail.baseRole;
        if (statusEl) statusEl.textContent = '● 5 Nodos Conectados en Formación (Hop-to-Hop)';
      }, 4200);
    });
  }

  // Botón para simular ráfaga de voz PTT por GATT
  const btnPttTest = document.getElementById('btnSimulatePtt');
  if (btnPttTest) {
    btnPttTest.addEventListener('click', () => {
      const leader = nodes[nodes.length - 1];
      leader.role = '🎙️ HABLANDO';
      emitWave(leader, '#e5b869');
      if (statusEl) statusEl.textContent = '🎙️ Voz PTT cifrada (Opus/GATT) transmitida por Líder a todo el convoy...';

      for (let i = nodes.length - 1; i > 0; i--) {
        setTimeout(() => {
          emitPacket(nodes[i], nodes[i - 1], '#e5b869', 0.055);
        }, (nodes.length - 1 - i) * 140);
      }

      setTimeout(() => {
        leader.role = leader.baseRole;
        if (statusEl) statusEl.textContent = '● 5 Nodos Conectados en Formación (Hop-to-Hop)';
      }, 3200);
    });
  }
}

/* ==========================================================================
   2. CALCULADORA DE COSTO DE CLUB (BUSINESS MODEL OFICIAL)
   ========================================================================== */
function initPricingCalculator() {
  const membersSlider = document.getElementById('membersRange');
  const leadersSlider = document.getElementById('leadersRange');
  const membersCountEl = document.getElementById('membersCount');
  const leadersCountEl = document.getElementById('leadersCount');
  
  const leadersSubtotalEl = document.getElementById('leadersSubtotal');
  const membersSubtotalEl = document.getElementById('membersSubtotal');
  const grandTotalEl = document.getElementById('grandTotal');
  const costPerRiderEl = document.getElementById('costPerRider');

  if (!membersSlider || !leadersSlider) return;

  function update() {
    const members = parseInt(membersSlider.value, 10);
    const leaders = parseInt(leadersSlider.value, 10);

    const leadersCost = leaders * 15.0; // $15/mes por líder
    const membersCost = members * 2.50; // $2.50/mes por miembro
    const total = leadersCost + membersCost;
    const totalPeople = leaders + members;
    const perRider = totalPeople > 0 ? (total / totalPeople).toFixed(2) : '0.00';

    if (membersCountEl) membersCountEl.textContent = `${members} pilotos`;
    if (leadersCountEl) leadersCountEl.textContent = `${leaders} líder${leaders > 1 ? 'es' : ''}`;
    
    if (leadersSubtotalEl) leadersSubtotalEl.textContent = `$${leadersCost.toFixed(2)}/mes`;
    if (membersSubtotalEl) membersSubtotalEl.textContent = `$${membersCost.toFixed(2)}/mes`;
    if (grandTotalEl) grandTotalEl.textContent = `$${total.toFixed(2)} USD`;
    if (costPerRiderEl) costPerRiderEl.textContent = `~$${perRider} / mes por piloto`;
  }

  membersSlider.addEventListener('input', update);
  leadersSlider.addEventListener('input', update);
  update();
}

/* ==========================================================================
   3. ACORDEÓN DE PREGUNTAS FRECUENTES (FAQ)
   ========================================================================== */
function initFaqAccordion() {
  const faqItems = document.querySelectorAll('.faq-item');
  faqItems.forEach(item => {
    const question = item.querySelector('.faq-question');
    if (question) {
      question.addEventListener('click', () => {
        const isActive = item.classList.contains('active');
        // Cerrar otros
        faqItems.forEach(other => other.classList.remove('active'));
        if (!isActive) {
          item.classList.add('active');
        }
      });
    }
  });
}

/* ==========================================================================
   4. CARTELERA EN VIVO DE RODADAS ABIERTAS (/rodadas?format=json)
   ========================================================================== */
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
    return flag + ' ' + name;
  };

  const renderEmpty = (message) => {
    grid.replaceChildren();
    const box = document.createElement('div');
    box.className = 'public-ride-empty';
    box.textContent = message;
    grid.appendChild(box);
  };

  const renderFilters = (countries) => {
    if (!filterBar) return;
    if (!Array.isArray(countries) || countries.length === 0) {
      filterBar.replaceChildren();
      return;
    }
    filterBar.replaceChildren();

    const makeBtn = (label, code) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'public-country-pill' + (activeCountry === code ? ' is-active' : '');
      btn.textContent = label;
      btn.addEventListener('click', () => {
        activeCountry = code;
        loadRides();
      });
      return btn;
    };

    filterBar.appendChild(makeBtn('Todos los países', ''));
    countries.forEach((code) => {
      filterBar.appendChild(makeBtn(formatCountry(code), code));
    });
  };

  const loadRides = () => {
    const url = activeCountry
      ? '/rodadas?format=json&country=' + encodeURIComponent(activeCountry)
      : '/rodadas?format=json';

    fetch(url, { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('HTTP ' + res.status))))
      .then((data) => {
        renderFilters(data && data.countries);
        const rides = Array.isArray(data && data.rides) ? data.rides.slice(0, 6) : [];
        if (!rides.length) {
          renderEmpty('Todavía no hay rodadas públicas activas' + (activeCountry ? ' en ' + formatCountry(activeCountry) : '') + '. Crea una rodada en tu club desde la app Android y activa "Compartir rodada públicamente en la web" para que aparezca aquí.');
          return;
        }

        grid.replaceChildren();
        rides.forEach((ride) => {
          const card = document.createElement('article');
          card.className = 'public-ride-card';

          const badge = document.createElement('span');
          badge.className = 'public-ride-badge';
          badge.textContent = ride.countryCode ? 'RODADA ABIERTA · ' + formatCountry(ride.countryCode) : 'RODADA ABIERTA';

          const title = document.createElement('h3');
          title.textContent = ride.title || 'Rodada de Motoclub';

          const club = document.createElement('p');
          club.className = 'public-ride-club';
          club.textContent = ride.clubName || 'Motoclub';

          const meta = document.createElement('div');
          meta.className = 'public-ride-meta';

          const routeText = [ride.meetingPointName || ride.meetingPoint, ride.destinationName || ride.destination].filter(Boolean).join(' → ');
          if (routeText) {
            const spanRoute = document.createElement('span');
            spanRoute.textContent = '📍 ' + routeText;
            meta.appendChild(spanRoute);
          }

          if (ride.estimatedDistanceKm != null || ride.distanceKm != null) {
            const km = ride.estimatedDistanceKm != null ? ride.estimatedDistanceKm : ride.distanceKm;
            const spanKm = document.createElement('span');
            spanKm.textContent = '🛣️ ' + km + ' km';
            meta.appendChild(spanKm);
          }

          if (ride.startsAt) {
            const date = new Date(ride.startsAt);
            if (!Number.isNaN(date.getTime())) {
              const spanDate = document.createElement('span');
              spanDate.textContent = '📅 ' + date.toLocaleDateString('es-VE', {
                day: 'numeric',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit'
              });
              meta.appendChild(spanDate);
            }
          }

          const link = document.createElement('a');
          link.className = 'public-ride-link';
          link.href = ride.url || ('/rodadas/' + encodeURIComponent(String(ride.slug || '')));
          link.textContent = 'Ver recorrido y unirme →';

          card.appendChild(badge);
          card.appendChild(title);
          card.appendChild(club);
          card.appendChild(meta);
          card.appendChild(link);
          grid.appendChild(card);
        });
      })
      .catch(() => {
        renderEmpty('No se pudieron cargar las rodadas en este momento. Visita /rodadas para ver la cartelera.');
      });
  };

  loadRides();
}
