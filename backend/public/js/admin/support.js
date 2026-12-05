/**
 * Backoffice Support & Moderation Tab (#tab-support)
 * Handles App Bug Reports, Escalated Moderation Reports (R13.5),
 * Support Tickets Chat, and Promotional Banners.
 * 100% safe DOM construction (zero innerHTML).
 */

import { adminApi } from '../api.js';
import { clearEl, el, formatDateTime, safeColorHex, safeHttpUrl } from '../lib/dom.js';
import { isAbortError } from '../lib/http.js';
import { confirmModal, promptModal, showToast } from '../lib/modal.js';

let activeTicketId = null;
let supportAbort = null;
let formsBound = false;

const APP_REPORT_STATUSES = ['open', 'in_progress', 'resolved', 'closed'];
const REPLY_MIN_LENGTH = 2;
const REPLY_MAX_LENGTH = 3000;

/** Unsent reply text per report id, kept across list re-renders. */
const replyDrafts = new Map();

function buildOfficialReplyBox(report) {
  if (!report.adminReply) return null;
  const sentAt = report.repliedAt ? ` · ${formatDateTime(report.repliedAt)}` : '';
  return el('div', { className: 'support-reply-box' }, [
    el('div', { className: 'support-reply-title' }, [`💬 Respuesta oficial enviada${sentAt}`]),
    el('p', { className: 'support-reply-text' }, [report.adminReply])
  ]);
}

function buildReplyForm(report) {
  const inputId = `app-report-reply-${report.id}`;
  const errorId = `${inputId}-error`;
  const errorEl = el('p', { id: errorId, className: 'field-error', role: 'alert', hidden: true });
  const textarea = el('textarea', {
    id: inputId,
    className: 'support-reply-input',
    rows: 2,
    maxlength: REPLY_MAX_LENGTH,
    required: true,
    placeholder: 'Responder al piloto (visible en Soporte de su app)…',
    'aria-describedby': errorId,
    value: replyDrafts.get(report.id) || '',
    onInput: (event) => {
      replyDrafts.set(report.id, event.currentTarget.value);
      if (!errorEl.hidden) {
        errorEl.hidden = true;
        textarea.removeAttribute('aria-invalid');
      }
    }
  });
  const submitBtn = el('button', { type: 'submit', className: 'btn-primary btn-sm' }, [
    report.adminReply ? 'Actualizar respuesta' : 'Responder'
  ]);

  const showError = (message) => {
    errorEl.textContent = message;
    errorEl.hidden = false;
    textarea.setAttribute('aria-invalid', 'true');
    textarea.focus();
  };

  return el('form', {
    className: 'support-reply-form',
    novalidate: true,
    onSubmit: async (event) => {
      event.preventDefault();
      const text = textarea.value.trim();
      if (text.length < REPLY_MIN_LENGTH) {
        showError(`Escribe una respuesta de al menos ${REPLY_MIN_LENGTH} caracteres.`);
        return;
      }
      if (text.length > REPLY_MAX_LENGTH) {
        showError(`La respuesta no puede superar ${REPLY_MAX_LENGTH} caracteres.`);
        return;
      }
      submitBtn.disabled = true;
      try {
        await adminApi.replyToAppSupportReport(report.id, text);
        replyDrafts.delete(report.id);
        showToast('Respuesta enviada al piloto.', 'success');
        await loadAppSupportReports();
      } catch (err) {
        showError(err instanceof Error ? err.message : 'No se pudo enviar la respuesta al piloto.');
      } finally {
        submitBtn.disabled = false;
      }
    }
  }, [
    el('label', { for: inputId, className: 'sr-only' }, [`Respuesta oficial para el reporte ${report.subject || report.id}`]),
    el('div', { className: 'support-reply-row' }, [textarea, submitBtn]),
    errorEl
  ]);
}

function updateSupportBadge(count) {
  const badge = document.getElementById('badge-escalated-count');
  if (!badge) return;
  const num = Number(count) || 0;
  badge.textContent = String(num);
  badge.hidden = num <= 0;
}

export async function loadSupportSection() {
  if (supportAbort) supportAbort.abort();
  supportAbort = new AbortController();
  const signal = supportAbort.signal;

  const [appData, escalatedData] = await Promise.all([
    loadAppSupportReports({ signal }),
    loadEscalatedReports({ signal }),
    loadTicketsList({ signal }),
    loadPromoBannersAdmin({ signal })
  ]);

  const openApp = (appData?.reports || []).filter((r) => r.status === 'open' || r.status === 'in_progress').length;
  const openEsc = (escalatedData?.reports || []).length;
  updateSupportBadge(openApp + openEsc);
}

export async function loadAppSupportReports({ signal } = {}) {
  const container = document.getElementById('app-support-reports-list');
  if (!container) return null;

  try {
    const data = await adminApi.getAppSupportReports({}, { signal });
    const reports = Array.isArray(data?.reports) ? data.reports : [];
    clearEl(container);

    if (reports.length === 0) {
      container.appendChild(
        el('div', { className: 'empty-card' }, ['No hay reportes de bugs enviados desde la app o /soporte.'])
      );
      return data;
    }

    for (const r of reports) {
      const statusSelect = el(
        'select',
        {
          className: 'filter-select',
          'aria-label': `Estado del reporte ${r.subject}`,
          onChange: async (event) => {
            const nextStatus = event.currentTarget.value;
            try {
              const result = await adminApi.updateAppSupportReportStatus(r.id, nextStatus);
              if (result?.success) {
                showToast(`Reporte actualizado a "${nextStatus}".`, 'success');
              }
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'No se pudo actualizar el estado.', 'error');
            }
            await loadAppSupportReports();
          }
        },
        APP_REPORT_STATUSES.map((s) => el('option', { value: s, selected: s === r.status }, [s]))
      );

      const screenshotBtn = r.hasScreenshot
        ? el('button', {
            type: 'button',
            className: 'btn-secondary btn-sm',
            onClick: async () => {
              try {
                await adminApi.downloadAppSupportReportScreenshot(r.id);
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'No se pudo descargar la captura.', 'error');
              }
            }
          }, ['📎 Descargar captura'])
        : null;

      const isClosed = r.status === 'resolved' || r.status === 'closed';
      container.appendChild(
        el('article', { className: 'support-card' }, [
          el('div', { className: 'ticket-top' }, [
            el('div', { className: 'pill-group' }, [
              el('span', { className: 'pill pill-mc' }, [r.userId ? 'REPORTE APP' : 'PORTAL /SOPORTE']),
              el('span', { className: `pill ${isClosed ? 'pill-active' : 'pill-grace'}` }, [r.status || 'open'])
            ]),
            el('span', { className: 'cell-secondary tabular-nums' }, [formatDateTime(r.createdAt)])
          ]),
          el('h4', { className: 'ticket-subject' }, [r.subject || 'Sin asunto']),
          el('p', { className: 'support-message-box' }, [r.message || '']),
          el('div', { className: 'ticket-meta' }, [
            el('span', {}, ['Usuario: ', el('strong', {}, [r.userName || r.userEmail || r.userId || 'Reporte público'])]),
            el('span', { className: 'tabular-nums' }, ['ID: ', el('code', {}, [r.id])])
          ]),
          el('div', { className: 'action-row' }, [
            screenshotBtn,
            el('label', { className: 'inline-field-label' }, ['Estado:', statusSelect])
          ]),
          buildOfficialReplyBox(r),
          buildReplyForm(r)
        ])
      );
    }

    return data;
  } catch (err) {
    if (isAbortError(err)) return null;
    clearEl(container);
    container.appendChild(el('div', { className: 'empty-card' }, ['No se pudieron cargar los reportes de bugs.']));
    return null;
  }
}

export async function loadEscalatedReports({ signal } = {}) {
  const container = document.getElementById('escalated-reports-list');
  if (!container) return null;

  try {
    const data = await adminApi.getEscalatedReports({ signal });
    const reports = Array.isArray(data?.reports) ? data.reports : [];
    clearEl(container);

    if (reports.length === 0) {
      container.appendChild(
        el('div', { className: 'empty-card' }, ['No hay reportes de convivencia pendientes de resolución.'])
      );
      return data;
    }

    for (const r of reports) {
      const handleResolve = async (action, label) => {
        const notes = await promptModal({
          title: `Resolver reporte — ${label}`,
          message: `Reportado: ${r.reported_name || r.reported_email || 'Usuario'} · Club: ${r.group_name || '—'}`,
          label: 'Nota de auditoría oficial',
          defaultValue: 'Resolución de convivencia emitida',
          inputType: 'textarea',
          confirmLabel: label
        });
        if (notes === null) return;
        try {
          await adminApi.resolveReport(r.id, action, notes);
          showToast('Reporte resuelto y registrado en auditoría.', 'success');
          await loadEscalatedReports();
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'No se pudo resolver el reporte.', 'error');
        }
      };

      container.appendChild(
        el('article', { className: 'support-card' }, [
          el('div', { className: 'ticket-top' }, [
            el('span', { className: 'pill pill-suspended' }, ['REPORTE ESCALADO']),
            el('span', { className: 'cell-secondary tabular-nums' }, [formatDateTime(r.created_at)])
          ]),
          el('h4', { className: 'ticket-subject' }, [`Motivo: ${String(r.reason || 'Sin especificar').toUpperCase()}`]),
          el('p', { className: 'support-message-box' }, [
            r.notes || 'Conducta infractora denunciada por miembros en carretera.'
          ]),
          el('div', { className: 'ticket-meta' }, [
            el('span', {}, ['Denunciante: ', el('strong', {}, [r.reporter_name || r.reporter_email || '—'])]),
            el('span', {}, ['Reportado: ', el('strong', {}, [r.reported_name || r.reported_email || '—'])]),
            el('span', {}, ['Club: ', el('strong', {}, [r.group_name || '—'])])
          ]),
          el('div', { className: 'action-row' }, [
            el('button', {
              type: 'button',
              className: 'btn-primary btn-sm',
              onClick: () => handleResolve('warning', 'Emitir Advertencia')
            }, ['Emitir Advertencia']),
            el('button', {
              type: 'button',
              className: 'btn-secondary btn-sm is-danger-outline',
              onClick: () => handleResolve('platform_suspended', 'Suspender Cuenta')
            }, ['Suspender Cuenta'])
          ])
        ])
      );
    }
    return data;
  } catch (err) {
    if (isAbortError(err)) return null;
    clearEl(container);
    container.appendChild(el('div', { className: 'empty-card' }, ['No se pudieron cargar los reportes escalados.']));
    return null;
  }
}

export async function loadTicketsList({ signal } = {}) {
  const listContainer = document.getElementById('support-tickets-list');
  if (!listContainer) return null;

  try {
    const data = await adminApi.getSupportTickets({}, { signal });
    const tickets = Array.isArray(data?.tickets) ? data.tickets : [];
    clearEl(listContainer);

    if (tickets.length === 0) {
      listContainer.appendChild(el('div', { className: 'empty-card' }, ['No hay tickets de soporte registrados.']));
      return data;
    }

    for (const t of tickets) {
      const btn = el('button', {
        type: 'button',
        className: `ticket-item${t.id === activeTicketId ? ' active' : ''}`,
        dataset: { id: t.id },
        onClick: () => {
          activeTicketId = t.id;
          listContainer.querySelectorAll('.ticket-item').forEach((node) => {
            node.classList.toggle('active', node.dataset.id === activeTicketId);
          });
          openTicketChat(t.id);
        }
      }, [
        el('div', { className: 'ticket-top' }, [
          el('span', { className: 'pill pill-mc' }, [t.category || 'general']),
          el('span', { className: `pill ${t.status === 'resolved' ? 'pill-active' : 'pill-grace'}` }, [t.status || 'open'])
        ]),
        el('div', { className: 'ticket-subject' }, [t.subject || 'Sin asunto']),
        el('div', { className: 'ticket-meta' }, [
          el('span', {}, [t.userName || t.userEmail || 'Piloto']),
          el('span', { className: 'tabular-nums' }, [`${t.messagesCount ?? 0} msgs`])
        ])
      ]);
      listContainer.appendChild(btn);
    }

    if (!activeTicketId && tickets.length > 0) {
      activeTicketId = tickets[0].id;
      listContainer.firstElementChild?.classList.add('active');
      await openTicketChat(activeTicketId);
    }
    return data;
  } catch (err) {
    if (isAbortError(err)) return null;
    clearEl(listContainer);
    listContainer.appendChild(el('div', { className: 'empty-card' }, ['No se pudieron cargar los tickets.']));
    return null;
  }
}

async function openTicketChat(ticketId) {
  const chatSubject = document.getElementById('chat-ticket-subject');
  const chatMeta = document.getElementById('chat-ticket-meta');
  const messagesBox = document.getElementById('chat-messages-container');
  if (!chatSubject || !messagesBox) return;

  try {
    const data = await adminApi.getTicketDetails(ticketId);
    if (!data?.ticket) return;

    chatSubject.textContent = data.ticket.subject || 'Ticket de soporte';
    if (chatMeta) {
      const userName = data.ticket.user_name || data.ticket.userName || 'Usuario';
      const groupName = data.ticket.group_name || data.ticket.groupName || 'Sin club';
      chatMeta.textContent = `${userName} (${groupName}) · Categoría: ${data.ticket.category || 'general'}`;
    }

    clearEl(messagesBox);
    const messages = Array.isArray(data.messages) ? data.messages : [];
    if (messages.length === 0) {
      messagesBox.appendChild(el('div', { className: 'chat-empty' }, ['Sin mensajes en este hilo todavía.']));
    } else {
      for (const m of messages) {
        const isAdmin = Boolean(m.is_admin);
        messagesBox.appendChild(
          el('div', { className: `chat-bubble ${isAdmin ? 'admin' : 'user'}` }, [
            el('div', { className: 'chat-bubble-author' }, [
              isAdmin ? 'Soporte Ruta Biker Sync' : (m.sender_name || 'Piloto')
            ]),
            el('div', {}, [m.message || '']),
            el('div', { className: 'chat-bubble-time tabular-nums' }, [formatDateTime(m.created_at)])
          ])
        );
      }
    }
    messagesBox.scrollTop = messagesBox.scrollHeight;
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'No se pudo abrir el ticket.', 'error');
  }
}

function resetPromoBannerForm() {
  const setVal = (id, val) => {
    const node = document.getElementById(id);
    if (node) node.value = val;
  };
  setVal('promo-banner-id', '');
  setVal('promo-title', '');
  setVal('promo-badge', '');
  setVal('promo-subtitle', '');
  setVal('promo-image-url', '');
  setVal('promo-color', '#E5B869');
  setVal('promo-cta-label', 'Ver más');
  setVal('promo-cta-target', '');
  setVal('promo-frequency', 'once_per_day');
  setVal('promo-priority', '10');
  const activeBox = document.getElementById('promo-active');
  if (activeBox) activeBox.checked = true;
  const errEl = document.getElementById('promo-form-error');
  if (errEl) {
    errEl.textContent = '';
    errEl.hidden = true;
  }
}

function populatePromoForm(banner) {
  const setVal = (id, val) => {
    const node = document.getElementById(id);
    if (node) node.value = val;
  };
  setVal('promo-banner-id', banner.id || '');
  setVal('promo-title', banner.title || '');
  setVal('promo-badge', banner.badgeText || '');
  setVal('promo-subtitle', banner.subtitle || '');
  setVal('promo-image-url', banner.imageUrl || '');
  setVal('promo-color', safeColorHex(banner.accentColorHex, '#E5B869'));
  setVal('promo-cta-label', banner.ctaLabel || 'Ver más');
  setVal('promo-cta-target', banner.ctaTarget || '');
  setVal('promo-frequency', banner.frequency || 'once_per_day');
  setVal('promo-priority', String(banner.priority ?? 0));
  const activeBox = document.getElementById('promo-active');
  if (activeBox) activeBox.checked = Boolean(banner.active);
  document.getElementById('promo-title')?.focus();
}

export async function loadPromoBannersAdmin({ signal } = {}) {
  const container = document.getElementById('promo-banners-list');
  if (!container) return null;

  try {
    const data = await adminApi.getPromoBanners({ signal });
    const banners = Array.isArray(data?.banners) ? data.banners : [];
    clearEl(container);

    if (banners.length === 0) {
      container.appendChild(
        el('div', { className: 'empty-card' }, ['No hay banners promocionales configurados todavía.'])
      );
      return data;
    }

    for (const b of banners) {
      const safeHex = safeColorHex(b.accentColorHex, '#E5B869');
      container.appendChild(
        el('article', {
          className: 'support-card promo-card',
          style: { borderLeft: `4px solid ${safeHex}` }
        }, [
          el('div', { className: 'ticket-top' }, [
            el('span', { className: `pill ${b.active ? 'pill-active' : 'pill-suspended'}` }, [
              b.active ? 'ACTIVO' : 'PAUSADO'
            ]),
            el('span', { className: 'cell-secondary tabular-nums' }, [
              `Prioridad ${b.priority ?? 0} · ${b.frequency || 'once_per_day'}`
            ])
          ]),
          el('h4', { className: 'ticket-subject' }, [
            b.badgeText ? `${b.title} · [${b.badgeText}]` : (b.title || 'Sin título')
          ]),
          el('p', { className: 'cell-secondary' }, [b.subtitle || 'Sin subtítulo']),
          el('div', { className: 'action-row' }, [
            el('button', {
              type: 'button',
              className: 'btn-secondary btn-sm',
              onClick: () => populatePromoForm(b)
            }, ['Editar']),
            el('button', {
              type: 'button',
              className: 'btn-secondary btn-sm',
              onClick: async () => {
                try {
                  await adminApi.updatePromoBanner(b.id, { active: !b.active });
                  showToast(`Banner ${!b.active ? 'activado' : 'pausado'}.`, 'success');
                  await loadPromoBannersAdmin();
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Error al actualizar el banner.', 'error');
                }
              }
            }, [b.active ? 'Pausar' : 'Activar']),
            el('button', {
              type: 'button',
              className: 'btn-secondary btn-sm is-danger-outline',
              onClick: async () => {
                const ok = await confirmModal({
                  title: 'Eliminar banner promocional',
                  message: `¿Confirmas eliminar permanentemente el banner "${b.title}"?`,
                  confirmLabel: 'Eliminar',
                  danger: true
                });
                if (!ok) return;
                try {
                  await adminApi.deletePromoBanner(b.id);
                  showToast('Banner eliminado.', 'success');
                  await loadPromoBannersAdmin();
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Error al eliminar el banner.', 'error');
                }
              }
            }, ['Eliminar'])
          ])
        ])
      );
    }
    return data;
  } catch (err) {
    if (isAbortError(err)) return null;
    clearEl(container);
    container.appendChild(el('div', { className: 'empty-card' }, ['No se pudieron cargar los banners.']));
    return null;
  }
}

export function initSupportControls() {
  if (formsBound) return;
  formsBound = true;

  // Ticket reply form
  const replyForm = document.getElementById('ticket-reply-form');
  if (replyForm) {
    replyForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!activeTicketId) {
        showToast('Selecciona un ticket de la lista primero.', 'warning');
        return;
      }
      const input = document.getElementById('input-ticket-reply');
      const msg = input?.value.trim() || '';
      if (!msg) return;
      const sendBtn = document.getElementById('btn-send-reply');
      if (sendBtn) sendBtn.disabled = true;
      try {
        await adminApi.sendTicketMessage(activeTicketId, msg, 'waiting_user');
        if (input) input.value = '';
        showToast('Respuesta enviada al piloto.', 'success');
        await Promise.all([openTicketChat(activeTicketId), loadTicketsList()]);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'No se pudo enviar la respuesta.', 'error');
      } finally {
        if (sendBtn) sendBtn.disabled = false;
      }
    });
  }

  // Promo banner form
  const promoForm = document.getElementById('promo-banner-form');
  const resetBtn = document.getElementById('btn-reset-promo-banner');
  if (resetBtn) resetBtn.addEventListener('click', resetPromoBannerForm);

  if (promoForm) {
    promoForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errEl = document.getElementById('promo-form-error');
      const showFormError = (msg) => {
        if (!errEl) return;
        errEl.textContent = msg;
        errEl.hidden = !msg;
      };

      const id = document.getElementById('promo-banner-id')?.value.trim() || '';
      const title = document.getElementById('promo-title')?.value.trim() || '';
      const imageUrlRaw = document.getElementById('promo-image-url')?.value.trim() || '';
      const ctaTargetRaw = document.getElementById('promo-cta-target')?.value.trim() || '';
      const colorRaw = document.getElementById('promo-color')?.value.trim() || '#E5B869';

      if (title.length < 2) {
        showFormError('Ingresa un título válido (mínimo 2 caracteres).');
        document.getElementById('promo-title')?.focus();
        return;
      }
      if (imageUrlRaw && !safeHttpUrl(imageUrlRaw)) {
        showFormError('La URL de imagen debe comenzar con https:// o http://.');
        document.getElementById('promo-image-url')?.focus();
        return;
      }
      const isSafeInternalPath = ctaTargetRaw.startsWith('/') && !ctaTargetRaw.startsWith('//');
      if (ctaTargetRaw && !isSafeInternalPath && !safeHttpUrl(ctaTargetRaw)) {
        showFormError('El destino CTA debe ser una ruta interna (/...) o una URL http(s):// válida.');
        document.getElementById('promo-cta-target')?.focus();
        return;
      }

      showFormError('');
      const payload = {
        title,
        badgeText: document.getElementById('promo-badge')?.value.trim() || '',
        subtitle: document.getElementById('promo-subtitle')?.value.trim() || '',
        imageUrl: imageUrlRaw,
        accentColorHex: safeColorHex(colorRaw, '#E5B869'),
        ctaLabel: document.getElementById('promo-cta-label')?.value.trim() || 'Ver más',
        ctaTarget: ctaTargetRaw,
        frequency: document.getElementById('promo-frequency')?.value || 'once_per_day',
        priority: Number(document.getElementById('promo-priority')?.value || 0),
        active: Boolean(document.getElementById('promo-active')?.checked)
      };

      const saveBtn = document.getElementById('btn-save-promo-banner');
      if (saveBtn) saveBtn.disabled = true;
      try {
        if (id) {
          await adminApi.updatePromoBanner(id, payload);
          showToast('Banner promocional actualizado.', 'success');
        } else {
          await adminApi.createPromoBanner(payload);
          showToast('Banner promocional creado.', 'success');
        }
        resetPromoBannerForm();
        await loadPromoBannersAdmin();
      } catch (err) {
        showFormError(err instanceof Error ? err.message : 'No se pudo guardar el banner.');
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });
  }
}
