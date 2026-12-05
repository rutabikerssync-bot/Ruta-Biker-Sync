/**
 * Ruta Biker Sync — Public Support Portal Controller (/soporte)
 * - Public bug report submission -> POST /v1/public/support/report
 * - Accessible inline validation (aria-invalid), screenshot compression & preview
 * - Accessible FAQ accordion (<button aria-expanded>)
 * - Pilot diagnostic viewer -> GET /v1/support/devices/light (with Pause/Resume & document.hidden pause)
 */

import { clearEl, el, formatDateTime, patchKeyedRows } from './lib/dom.js';
import { HttpError, isAbortError, requestJson } from './lib/http.js';
import { showToast } from './lib/modal.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PILOT_POLL_MS = 20000;

let compressedScreenshotInfo = null;
let previewObjectUrl = null;
let pilotKeyMemory = '';
let pilotPollTimer = null;
let pilotAbort = null;
let pilotPaused = false;
let pilotActive = false;

async function prefillReleaseVersion() {
  const versionInput = document.getElementById('support-version');
  if (!versionInput || versionInput.value.trim()) return;
  try {
    const res = await fetch('/app-release.json', { headers: { Accept: 'application/json' } });
    if (!res.ok) return;
    const data = await res.json();
    if (data?.versionName) {
      versionInput.value = String(data.versionName);
    }
  } catch {
    // Non-blocking enhancement
  }
}

function setFieldError(inputId, errorId, message) {
  const input = document.getElementById(inputId);
  const errEl = document.getElementById(errorId);
  if (input) {
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  if (errEl) {
    errEl.textContent = message || '';
    errEl.hidden = !message;
  }
}

function clearScreenshotPreview() {
  compressedScreenshotInfo = null;
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
  const input = document.getElementById('support-screenshot');
  const wrap = document.getElementById('screenshot-preview-wrap');
  const img = document.getElementById('screenshot-preview-img');
  if (input) input.value = '';
  if (img) img.removeAttribute('src');
  if (wrap) wrap.hidden = true;
}

async function compressImageFile(file) {
  const bitmap = await createImageBitmap(file);
  const maxDim = 1280;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const targetW = Math.max(1, Math.round(bitmap.width * scale));
  const targetH = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0, targetW, targetH);
  bitmap.close();

  const blob = await new Promise((resolve) => {
    canvas.toBlob((out) => resolve(out), 'image/webp', 0.8);
  });
  const finalBlob = blob || file;
  return {
    blob: finalBlob,
    width: targetW,
    height: targetH,
    originalKb: Math.round(file.size / 1024),
    compressedKb: Math.max(1, Math.round(finalBlob.size / 1024))
  };
}

function initScreenshotPicker() {
  const fileInput = document.getElementById('support-screenshot');
  const removeBtn = document.getElementById('btn-remove-screenshot');
  const wrap = document.getElementById('screenshot-preview-wrap');
  const img = document.getElementById('screenshot-preview-img');
  const info = document.getElementById('screenshot-preview-info');

  if (removeBtn) {
    removeBtn.addEventListener('click', clearScreenshotPreview);
  }

  if (!fileInput) return;
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) {
      clearScreenshotPreview();
      return;
    }
    if (!file.type.startsWith('image/')) {
      showToast('Selecciona un archivo de imagen válido (PNG, JPEG o WebP).', 'warning');
      clearScreenshotPreview();
      return;
    }
    try {
      const result = await compressImageFile(file);
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = URL.createObjectURL(result.blob);
      compressedScreenshotInfo = result;
      if (img) img.src = previewObjectUrl;
      if (info) {
        info.textContent = `${result.width}×${result.height} · ${result.compressedKb} KB (antes ${result.originalKb} KB)`;
      }
      if (wrap) wrap.hidden = false;
    } catch {
      showToast('No se pudo procesar la captura seleccionada.', 'error');
      clearScreenshotPreview();
    }
  });
}

function initSupportForm() {
  const form = document.getElementById('public-support-form');
  const alertEl = document.getElementById('support-form-alert');
  const submitBtn = document.getElementById('btn-submit-support');
  const successCard = document.getElementById('support-success-card');
  const successMsg = document.getElementById('support-success-msg');
  const trackingEl = document.getElementById('support-tracking-id');
  const copyBtn = document.getElementById('btn-copy-tracking');
  const newBtn = document.getElementById('btn-new-report');

  if (!form) return;

  const showAlert = (msg) => {
    if (!alertEl) return;
    alertEl.textContent = msg || '';
    alertEl.hidden = !msg;
  };

  if (copyBtn && trackingEl) {
    copyBtn.addEventListener('click', async () => {
      const id = trackingEl.textContent.trim();
      if (!id) return;
      try {
        await navigator.clipboard.writeText(id);
        showToast('Código de seguimiento copiado al portapapeles.', 'success');
      } catch {
        showToast(`Código: ${id}`, 'info');
      }
    });
  }

  if (newBtn) {
    newBtn.addEventListener('click', () => {
      if (successCard) successCard.hidden = true;
      form.hidden = false;
      document.getElementById('support-subject')?.focus();
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    showAlert('');

    const subject = document.getElementById('support-subject')?.value.trim() || '';
    const message = document.getElementById('support-message')?.value.trim() || '';
    const contactEmail = document.getElementById('support-email')?.value.trim() || '';
    const appVersion = document.getElementById('support-version')?.value.trim() || '';
    const deviceInfo = document.getElementById('support-device')?.value.trim() || '';
    const website = document.getElementById('support-website')?.value || '';

    let valid = true;
    if (subject.length < 3) {
      setFieldError('support-subject', 'err-support-subject', 'Escribe un asunto de al menos 3 caracteres.');
      valid = false;
    } else {
      setFieldError('support-subject', 'err-support-subject', '');
    }

    if (contactEmail && !EMAIL_RE.test(contactEmail)) {
      setFieldError('support-email', 'err-support-email', 'Ingresa un correo electrónico válido o déjalo vacío.');
      valid = false;
    } else {
      setFieldError('support-email', 'err-support-email', '');
    }

    if (message.length < 10) {
      setFieldError('support-message', 'err-support-message', 'Describe el problema con al menos 10 caracteres.');
      valid = false;
    } else {
      setFieldError('support-message', 'err-support-message', '');
    }

    if (!valid) {
      form.querySelector('[aria-invalid="true"]')?.focus();
      return;
    }

    const enrichedMessage = compressedScreenshotInfo
      ? `${message}\n\n[Captura preparada localmente: ${compressedScreenshotInfo.width}x${compressedScreenshotInfo.height}, ${compressedScreenshotInfo.compressedKb} KB]`
      : message;

    const payload = {
      subject,
      message: enrichedMessage,
      ...(contactEmail ? { contactEmail } : {}),
      ...(appVersion ? { appVersion } : {}),
      ...(deviceInfo ? { deviceInfo } : {}),
      ...(website ? { website } : {})
    };

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Enviando reporte…';
    }

    try {
      const res = await requestJson('/v1/public/support/report', {
        method: 'POST',
        body: payload
      });
      const reportId = res.data?.reportId || 'RECIBIDO';
      if (trackingEl) trackingEl.textContent = reportId;
      if (successMsg) {
        successMsg.textContent = res.data?.message || 'Reporte registrado correctamente.';
      }
      form.reset();
      clearScreenshotPreview();
      prefillReleaseVersion();
      form.hidden = true;
      if (successCard) successCard.hidden = false;
      showToast('Reporte de soporte enviado correctamente.', 'success');
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) {
        showAlert('Se alcanzó el límite de reportes por hora desde esta conexión. Intenta nuevamente más tarde.');
      } else {
        showAlert(err instanceof Error ? err.message : 'No se pudo enviar el reporte. Intenta de nuevo.');
      }
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Enviar Reporte de Soporte';
      }
    }
  });
}

function initFaqAccordion() {
  const triggers = Array.from(document.querySelectorAll('.faq-trigger'));
  for (const btn of triggers) {
    btn.addEventListener('click', () => {
      const expanded = btn.getAttribute('aria-expanded') === 'true';
      const panelId = btn.getAttribute('aria-controls');
      const panel = panelId ? document.getElementById(panelId) : null;
      btn.setAttribute('aria-expanded', String(!expanded));
      if (panel) panel.hidden = expanded;
    });
  }
}

function setPilotFeedback(message, tone = 'info') {
  const fb = document.getElementById('pilot-feedback');
  if (!fb) return;
  fb.textContent = message;
  fb.className = `diag-feedback tone-${tone}`;
  fb.hidden = !message;
}

function updatePilotPollStatus() {
  const statusEl = document.getElementById('pilot-poll-status');
  const toggleBtn = document.getElementById('btn-pilot-toggle');
  if (toggleBtn) {
    toggleBtn.disabled = !pilotActive;
    toggleBtn.textContent = pilotPaused ? '▶ Reanudar' : '⏸ Pausar';
    toggleBtn.setAttribute('aria-pressed', String(pilotPaused));
  }
  if (statusEl) {
    if (!pilotActive) statusEl.textContent = 'En espera';
    else if (pilotPaused) statusEl.textContent = 'Pausado';
    else if (document.hidden) statusEl.textContent = 'Pausado (pestaña oculta)';
    else statusEl.textContent = 'Activo · cada 20 s';
  }
}

async function fetchPilotDiagnostics() {
  const tbody = document.getElementById('pilot-devices-body');
  if (!tbody) return;

  if (pilotAbort) pilotAbort.abort();
  pilotAbort = new AbortController();

  const headers = pilotKeyMemory ? { 'x-rbs-pilot-key': pilotKeyMemory } : {};

  try {
    const res = await requestJson('/v1/support/devices/light', {
      method: 'GET',
      headers,
      signal: pilotAbort.signal
    });
    const devices = Array.isArray(res.data?.devices) ? res.data.devices : [];
    setPilotFeedback(
      `Telemetría actualizada (${new Date().toLocaleTimeString('es-MX')}): ${devices.length} dispositivo(s) reportando.`,
      'ok'
    );

    patchKeyedRows(
      tbody,
      devices,
      (d) => d.pilot_key_fp,
      (d) => {
        const model = [d.device_brand, d.device_model].filter(Boolean).join(' ') || 'Dispositivo Android';
        const bat = d.battery_pct == null ? '—' : `${d.battery_pct}%${d.is_charging ? ' ⚡' : ''}`;
        const batCls = d.battery_pct != null && d.battery_pct <= 20 ? 'pill-err' : 'pill-ok';
        return el('tr', {}, [
          el('td', {}, [el('strong', {}, [model])]),
          el('td', { className: 'tabular-nums' }, [`${d.pilot_build || 'pilot'} · ${d.pilot_key_fp || '—'}`]),
          el('td', {}, [el('span', { className: `pill ${batCls} tabular-nums` }, [bat])]),
          el('td', {}, [
            el('span', { className: 'pill pill-info tabular-nums' }, [
              `${String(d.mesh_state || 'idle').toUpperCase()}${d.peer_count != null ? ` · ${d.peer_count}` : ''}`
            ])
          ]),
          el('td', { className: 'tabular-nums' }, [formatDateTime(d.last_seen_at)]),
          el('td', {}, [d.last_error_short || 'Sin errores'])
        ]);
      },
      'No hay dispositivos piloto activos en este momento.',
      6
    );

    pilotActive = true;
    ensurePilotPolling();
    updatePilotPollStatus();
  } catch (err) {
    if (isAbortError(err)) return;
    stopPilotPolling();
    pilotActive = false;
    updatePilotPollStatus();
    if (err instanceof HttpError && err.status === 403) {
      setPilotFeedback('El modo piloto está desactivado en este entorno de servidor.', 'warn');
    } else if (err instanceof HttpError && err.status === 401) {
      setPilotFeedback('Clave de piloto inválida o requerida para este entorno.', 'error');
    } else {
      setPilotFeedback(err instanceof Error ? err.message : 'No se pudo consultar el diagnóstico piloto.', 'error');
    }
    clearEl(tbody);
    tbody.appendChild(
      el('tr', {}, [
        el('td', { colSpan: 6, className: 'table-empty' }, ['Sin datos de telemetría disponibles.'])
      ])
    );
  }
}

function ensurePilotPolling() {
  if (pilotPollTimer) return;
  pilotPollTimer = setInterval(() => {
    if (!pilotActive || pilotPaused || document.hidden) return;
    fetchPilotDiagnostics();
  }, PILOT_POLL_MS);
}

function stopPilotPolling() {
  if (pilotPollTimer) {
    clearInterval(pilotPollTimer);
    pilotPollTimer = null;
  }
}

function initPilotDiagnostics() {
  const form = document.getElementById('pilot-query-form');
  const keyInput = document.getElementById('pilot-key-input');
  const toggleBtn = document.getElementById('btn-pilot-toggle');

  if (form) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      pilotKeyMemory = keyInput?.value.trim() || '';
      pilotPaused = false;
      fetchPilotDiagnostics();
    });
  }

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      pilotPaused = !pilotPaused;
      updatePilotPollStatus();
    });
  }

  document.addEventListener('visibilitychange', () => {
    updatePilotPollStatus();
    if (!document.hidden && pilotActive && !pilotPaused) {
      fetchPilotDiagnostics();
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  prefillReleaseVersion();
  initScreenshotPicker();
  initSupportForm();
  initFaqAccordion();
  initPilotDiagnostics();
});
