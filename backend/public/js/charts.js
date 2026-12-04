/**
 * Ruta Biker Sync — Canvas Charts Engine (Dark Heritage Palette)
 * Renders ONLY real backend telemetry — never invents placeholder series.
 */

import { clearEl, el } from './lib/dom.js';

function prepareCanvas(canvasId, minHeight = 160) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(rect.width || canvas.clientWidth || 320, 220);
  const height = Math.max(rect.height || canvas.clientHeight || minHeight, minHeight);

  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

function drawEmptyState(ctx, width, height, message) {
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 13px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(message, width / 2, height / 2);
}

/**
 * Renders real club tier distribution & ride states from /v1/admin/analytics/overview.
 */
export function renderPlatformBreakdownChart(canvasId, { byTier, rides } = {}) {
  const setup = prepareCanvas(canvasId, 220);
  if (!setup) return;
  const { ctx, width, height } = setup;

  const items = [
    { label: 'RC', val: Number(byTier?.rc ?? 0), color: '#94A3B8' },
    { label: 'MG', val: Number(byTier?.mg ?? 0), color: '#38BDF8' },
    { label: 'GANG', val: Number(byTier?.gang ?? 0), color: '#C084FC' },
    { label: 'MC', val: Number(byTier?.mc ?? 0), color: '#E5B869' },
    { label: 'Cerradas', val: Number(rides?.completed ?? 0), color: '#34D399' },
    { label: 'Activas', val: Number(rides?.active ?? 0), color: '#C86D3B' },
    { label: 'Plan.', val: Number(rides?.planned ?? 0), color: '#FBBF24' }
  ];

  const maxVal = Math.max(...items.map((item) => item.val), 0);
  if (maxVal === 0) {
    drawEmptyState(ctx, width, height, 'Sin clubes ni rodadas registradas todavía.');
    return;
  }

  const pad = { top: 24, right: 16, bottom: 34, left: 38 };
  const plotW = Math.max(40, width - pad.left - pad.right);
  const plotH = Math.max(40, height - pad.top - pad.bottom);
  const scaleMax = Math.max(4, Math.ceil(maxVal * 1.2));

  // Grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#94A3B8';
  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const y = pad.top + (plotH / steps) * i;
    const labelVal = Math.round(scaleMax - (scaleMax / steps) * i);
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(width - pad.right, y);
    ctx.stroke();
    ctx.fillText(String(labelVal), pad.left - 8, y);
  }

  // Bars
  const slotW = plotW / items.length;
  const barW = Math.min(44, Math.max(16, slotW * 0.56));

  items.forEach((item, idx) => {
    const x = pad.left + slotW * idx + (slotW - barW) / 2;
    const barH = Math.max(item.val > 0 ? 4 : 0, (item.val / scaleMax) * plotH);
    const y = pad.top + plotH - barH;

    // Bar track
    ctx.fillStyle = 'rgba(148, 163, 184, 0.08)';
    ctx.fillRect(x, pad.top, barW, plotH);

    // Bar fill
    if (barH > 0) {
      ctx.fillStyle = item.color;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, barH, [5, 5, 0, 0]);
      ctx.fill();
    }

    // Value label
    ctx.fillStyle = '#F8FAFC';
    ctx.font = '700 11px Outfit, Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(String(item.val), x + barW / 2, Math.max(pad.top - 2, y - 4));

    // Axis label
    ctx.fillStyle = '#CBD5E1';
    ctx.font = '500 11px Inter, system-ui, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(item.label, x + barW / 2, pad.top + plotH + 10);
  });
}

/**
 * Renders real community rank donut chart with responsive HTML legend.
 */
export function renderRanksDonutChart(canvasId, legendId, ranks = null) {
  const setup = prepareCanvas(canvasId, 190);
  if (!setup) return;
  const { ctx, width, height } = setup;

  const segments = [
    { label: 'Novato', val: Number(ranks?.novato ?? 0), color: '#94A3B8' },
    { label: 'Rider', val: Number(ranks?.rider ?? 0), color: '#38BDF8' },
    { label: 'Veterano', val: Number(ranks?.veterano ?? 0), color: '#34D399' },
    { label: 'Élite', val: Number(ranks?.elite ?? 0), color: '#FBBF24' },
    { label: 'Leyenda', val: Number(ranks?.leyenda ?? 0), color: '#E5B869' }
  ];

  const total = segments.reduce((sum, s) => sum + s.val, 0);
  const legendEl = legendId ? document.getElementById(legendId) : null;

  if (legendEl) {
    clearEl(legendEl);
    for (const seg of segments) {
      const pct = total > 0 ? Math.round((seg.val / total) * 100) : 0;
      legendEl.appendChild(
        el('div', { className: 'chart-legend-item' }, [
          el('span', { className: 'chart-legend-dot', style: { backgroundColor: seg.color } }),
          el('span', { className: 'chart-legend-label' }, [seg.label]),
          el('span', { className: 'chart-legend-val tabular-nums' }, [`${seg.val} (${pct}%)`])
        ])
      );
    }
  }

  const centerX = width / 2;
  const centerY = height / 2;
  const outerR = Math.max(36, Math.min(width, height) * 0.42);
  const innerR = outerR * 0.66;

  if (total === 0) {
    ctx.beginPath();
    ctx.arc(centerX, centerY, outerR, 0, Math.PI * 2);
    ctx.arc(centerX, centerY, innerR, Math.PI * 2, 0, true);
    ctx.closePath();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.fill();
  } else {
    let startAngle = -Math.PI / 2;
    for (const seg of segments) {
      if (seg.val <= 0) continue;
      const slice = (seg.val / total) * Math.PI * 2;
      const endAngle = startAngle + slice;
      ctx.beginPath();
      ctx.arc(centerX, centerY, outerR, startAngle, endAngle);
      ctx.arc(centerX, centerY, innerR, endAngle, startAngle, true);
      ctx.closePath();
      ctx.fillStyle = seg.color;
      ctx.fill();
      startAngle = endAngle;
    }
  }

  ctx.fillStyle = '#F8FAFC';
  ctx.font = '800 22px Outfit, Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(total.toLocaleString('es-MX'), centerX, centerY - 7);

  ctx.fillStyle = '#94A3B8';
  ctx.font = '600 10px Inter, system-ui, sans-serif';
  ctx.fillText('PILOTOS', centerX, centerY + 13);
}

/**
 * Renders honest SOS emergency breakdown without fake fallbacks.
 */
export function renderSosMetricsChart(canvasId, sosData = null) {
  const setup = prepareCanvas(canvasId, 160);
  if (!setup) return;
  const { ctx, width, height } = setup;

  const confirmed = Number(sosData?.confirmed ?? 0);
  const cancelled = Number(sosData?.cancelled ?? 0);
  const total = confirmed + cancelled;

  if (total === 0) {
    drawEmptyState(ctx, width, height, 'Sin alertas SOS registradas en el periodo actual.');
    return;
  }

  const cancelledPct = Math.round((cancelled / total) * 100);
  const confirmedPct = Math.round((confirmed / total) * 100);
  const barWidth = Math.max(60, width - 32);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = '600 12px Inter, system-ui, sans-serif';

  ctx.fillStyle = '#34D399';
  ctx.fillText(`Canceladas en ventana de 20 s: ${cancelled} (${cancelledPct}%)`, 16, 28);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.beginPath();
  ctx.roundRect(16, 38, barWidth, 20, 6);
  ctx.fill();
  if (cancelledPct > 0) {
    ctx.fillStyle = '#34D399';
    ctx.beginPath();
    ctx.roundRect(16, 38, Math.max(8, barWidth * (cancelledPct / 100)), 20, 6);
    ctx.fill();
  }

  ctx.fillStyle = '#FB7185';
  ctx.fillText(`Emergencias confirmadas: ${confirmed} (${confirmedPct}%)`, 16, 90);
  ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
  ctx.beginPath();
  ctx.roundRect(16, 100, barWidth, 20, 6);
  ctx.fill();
  if (confirmedPct > 0) {
    ctx.fillStyle = '#FB7185';
    ctx.beginPath();
    ctx.roundRect(16, 100, Math.max(8, barWidth * (confirmedPct / 100)), 20, 6);
    ctx.fill();
  }

  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 11.5px Inter, system-ui, sans-serif';
  ctx.fillText(`Total de eventos observados en auditoría: ${total}`, 16, 146);
}
