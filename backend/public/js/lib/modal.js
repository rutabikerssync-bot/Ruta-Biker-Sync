/**
 * Accessible native <dialog> modal & non-blocking toast system.
 * Replaces blocking alert(), confirm(), and prompt().
 */

import { el } from './dom.js';

function getToastStack() {
  let stack = document.getElementById('rbs-toast-stack');
  if (!stack) {
    stack = el('div', {
      id: 'rbs-toast-stack',
      className: 'rbs-toast-stack',
      role: 'status',
      'aria-live': 'polite',
      'aria-atomic': 'false'
    });
    document.body.appendChild(stack);
  }
  return stack;
}

export function showToast(message, tone = 'info', durationMs = 4500) {
  const stack = getToastStack();
  const toast = el('div', {
    className: `rbs-toast tone-${tone}`,
    role: tone === 'error' ? 'alert' : 'status'
  }, [
    el('span', {}, [message]),
    el('button', {
      type: 'button',
      className: 'rbs-toast-close',
      'aria-label': 'Cerrar notificación',
      onClick: () => toast.remove()
    }, ['×'])
  ]);

  stack.appendChild(toast);
  if (durationMs > 0) {
    setTimeout(() => {
      if (toast.isConnected) toast.remove();
    }, durationMs);
  }
  return toast;
}

function createDialogShell(title, bodyNodes, actionNodes, { dismissible = true, onCancel = null, width = null } = {}) {
  const titleId = `rbs-dialog-title-${Math.random().toString(36).slice(2, 9)}`;
  const closeBtn = dismissible
    ? el('button', {
        type: 'button',
        className: 'rbs-dialog-close',
        'aria-label': 'Cerrar ventana',
        onClick: () => {
          if (onCancel) onCancel();
        }
      }, ['×'])
    : null;

  const dialog = el('dialog', {
    className: 'rbs-dialog',
    'aria-labelledby': titleId,
    style: width ? { width } : null
  }, [
    el('div', { className: 'rbs-dialog-header' }, [
      el('h2', { id: titleId, className: 'rbs-dialog-title' }, [title]),
      closeBtn
    ]),
    el('div', { className: 'rbs-dialog-body' }, bodyNodes),
    actionNodes.length > 0 ? el('div', { className: 'rbs-dialog-actions' }, actionNodes) : null
  ]);

  dialog.addEventListener('cancel', (event) => {
    if (!dismissible) {
      event.preventDefault();
      return;
    }
    if (onCancel) onCancel();
  });

  return dialog;
}

function captureActiveElement() {
  const elNode = document.activeElement;
  return elNode instanceof HTMLElement ? elNode : null;
}

function restoreFocus(node) {
  if (node && node.isConnected && typeof node.focus === 'function') {
    node.focus();
  }
}

export function alertModal({ title = 'Aviso', message = '', confirmLabel = 'Entendido' }) {
  return new Promise((resolve) => {
    const previouslyFocused = captureActiveElement();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      restoreFocus(previouslyFocused);
      resolve();
    };

    const confirmBtn = el('button', {
      type: 'button',
      className: 'rbs-btn-confirm',
      onClick: finish
    }, [confirmLabel]);

    const dialog = createDialogShell(
      title,
      [el('p', { className: 'rbs-dialog-message' }, [message])],
      [confirmBtn],
      { dismissible: true, onCancel: finish }
    );

    document.body.appendChild(dialog);
    dialog.showModal();
    confirmBtn.focus();
  });
}

export function confirmModal({
  title = 'Confirmar acción',
  message = '',
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  danger = false
}) {
  return new Promise((resolve) => {
    const previouslyFocused = captureActiveElement();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      restoreFocus(previouslyFocused);
      resolve(value);
    };

    const cancelBtn = el('button', {
      type: 'button',
      className: 'rbs-btn-cancel',
      onClick: () => finish(false)
    }, [cancelLabel]);

    const confirmBtn = el('button', {
      type: 'button',
      className: `rbs-btn-confirm${danger ? ' is-danger' : ''}`,
      onClick: () => finish(true)
    }, [confirmLabel]);

    const dialog = createDialogShell(
      title,
      [el('p', { className: 'rbs-dialog-message' }, [message])],
      [cancelBtn, confirmBtn],
      { dismissible: true, onCancel: () => finish(false) }
    );

    document.body.appendChild(dialog);
    dialog.showModal();
    confirmBtn.focus();
  });
}

export function promptModal({
  title = 'Ingresar valor',
  message = '',
  label = 'Valor',
  defaultValue = '',
  placeholder = '',
  inputType = 'text',
  min = null,
  max = null,
  confirmLabel = 'Aceptar',
  cancelLabel = 'Cancelar'
}) {
  return new Promise((resolve) => {
    const previouslyFocused = captureActiveElement();
    let settled = false;
    const inputId = `rbs-prompt-input-${Math.random().toString(36).slice(2, 9)}`;
    const errorNode = el('p', { className: 'rbs-dialog-error', hidden: true });

    const input = el(inputType === 'textarea' ? 'textarea' : 'input', {
      id: inputId,
      type: inputType === 'textarea' ? null : inputType,
      rows: inputType === 'textarea' ? 3 : null,
      value: defaultValue,
      placeholder,
      min,
      max
    });

    const finish = (value) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      restoreFocus(previouslyFocused);
      resolve(value);
    };

    const submit = () => {
      const val = input.value.trim();
      if (inputType === 'number') {
        const parsed = Number(val);
        if (!Number.isFinite(parsed) || (min != null && parsed < Number(min)) || (max != null && parsed > Number(max))) {
          errorNode.textContent = `Ingresa un número válido${min != null ? ` (mínimo ${min})` : ''}${max != null ? ` (máximo ${max})` : ''}.`;
          errorNode.hidden = false;
          input.focus();
          return;
        }
      }
      finish(val);
    };

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && inputType !== 'textarea') {
        event.preventDefault();
        submit();
      }
    });

    const cancelBtn = el('button', {
      type: 'button',
      className: 'rbs-btn-cancel',
      onClick: () => finish(null)
    }, [cancelLabel]);

    const confirmBtn = el('button', {
      type: 'button',
      className: 'rbs-btn-confirm',
      onClick: submit
    }, [confirmLabel]);

    const form = el('div', { className: 'rbs-dialog-field' }, [
      el('label', { for: inputId }, [label]),
      input,
      errorNode
    ]);

    const dialog = createDialogShell(
      title,
      [message ? el('p', { className: 'rbs-dialog-message' }, [message]) : null, form],
      [cancelBtn, confirmBtn],
      { dismissible: true, onCancel: () => finish(null) }
    );

    document.body.appendChild(dialog);
    dialog.showModal();
    input.focus();
    if (typeof input.select === 'function') input.select();
  });
}

export function contentModal({ title, bodyNodes, width = 'min(94vw, 720px)' }) {
  return new Promise((resolve) => {
    const previouslyFocused = captureActiveElement();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      restoreFocus(previouslyFocused);
      resolve();
    };

    const closeBtn = el('button', {
      type: 'button',
      className: 'rbs-btn-cancel',
      onClick: finish
    }, ['Cerrar']);

    const dialog = createDialogShell(title, bodyNodes, [closeBtn], {
      dismissible: true,
      onCancel: finish,
      width
    });

    document.body.appendChild(dialog);
    dialog.showModal();
    closeBtn.focus();
  });
}

/**
 * Dedicated Admin Session Login Modal (POST /v1/admin/session -> HttpOnly cookie).
 */
export function openAdminLoginModal({ onSubmit, initialError = '', dismissible = false }) {
  return new Promise((resolve) => {
    const previouslyFocused = captureActiveElement();
    const existing = document.getElementById('rbs-admin-login-dialog');
    if (existing) existing.remove();

    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      restoreFocus(previouslyFocused);
      resolve(ok);
    };

    const inputId = 'rbs-admin-login-key';
    const input = el('input', {
      id: inputId,
      name: 'apiKey',
      type: 'password',
      autocomplete: 'current-password',
      placeholder: 'Ingresa ADMIN_API_KEY del servidor',
      required: true
    });

    const errorEl = el('p', {
      id: 'rbs-admin-login-error',
      className: 'rbs-dialog-error',
      role: 'alert',
      hidden: !initialError
    }, [initialError]);

    const submitBtn = el('button', {
      type: 'submit',
      id: 'rbs-admin-login-submit',
      className: 'rbs-btn-confirm'
    }, ['Iniciar Sesión Segura']);

    const cancelBtn = dismissible
      ? el('button', {
          type: 'button',
          className: 'rbs-btn-cancel',
          onClick: () => finish(false)
        }, ['Cancelar'])
      : null;

    const form = el('form', {
      id: 'rbs-admin-login-form',
      className: 'rbs-dialog-field',
      onSubmit: async (event) => {
        event.preventDefault();
        const key = input.value.trim();
        if (!key) {
          errorEl.textContent = 'Ingresa la clave de administración para continuar.';
          errorEl.hidden = false;
          input.focus();
          return;
        }
        errorEl.hidden = true;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Verificando…';
        try {
          await onSubmit(key);
          input.value = '';
          finish(true);
        } catch (err) {
          errorEl.textContent = err instanceof Error ? err.message : 'Clave inválida o servidor no disponible.';
          errorEl.hidden = false;
          submitBtn.disabled = false;
          submitBtn.textContent = 'Iniciar Sesión Segura';
          input.focus();
          input.select();
        }
      }
    }, [
      el('p', { className: 'rbs-dialog-message' }, [
        'La sesión administrativa se almacena exclusivamente en una cookie segura HttpOnly (SameSite=Strict). Nunca guardamos claves secretas en localStorage.'
      ]),
      el('label', { for: inputId }, ['Clave Maestra de Administración (ADMIN_API_KEY)']),
      input,
      errorEl,
      el('div', { className: 'rbs-dialog-actions', style: { padding: '14px 0 0', background: 'transparent', borderTop: 'none' } }, [
        cancelBtn,
        submitBtn
      ])
    ]);

    const dialog = createDialogShell(
      'Acceso al Centro de Comando',
      [form],
      [],
      {
        dismissible,
        onCancel: () => {
          if (dismissible) finish(false);
        }
      }
    );
    dialog.id = 'rbs-admin-login-dialog';
    document.body.appendChild(dialog);
    dialog.showModal();
    input.focus();
  });
}
