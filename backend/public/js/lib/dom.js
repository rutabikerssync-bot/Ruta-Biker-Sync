/**
 * Safe DOM builders & reconciliation utilities.
 * Never assigns untrusted input to innerHTML.
 */

const SAFE_HEX_RE = /^#[0-9a-fA-F]{6}$/;

/**
 * Safely creates a DOM element with attributes, event listeners, and children.
 * String/number children are always inserted as Text nodes.
 */
export function el(tag, attrs = null, children = []) {
  const node = document.createElement(tag);

  if (attrs && typeof attrs === 'object') {
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;

      if (key === 'className' || key === 'class') {
        node.className = String(value);
      } else if (key === 'text' || key === 'textContent') {
        node.textContent = String(value);
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dKey, dVal] of Object.entries(value)) {
          if (dVal != null) node.dataset[dKey] = String(dVal);
        }
      } else if (key === 'style' && typeof value === 'object') {
        for (const [sKey, sVal] of Object.entries(value)) {
          if (sVal != null) node.style[sKey] = String(sVal);
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'required' || key === 'hidden') {
        node[key] = Boolean(value);
      } else if (key === 'value') {
        node.value = String(value);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child == null || child === false) continue;
    if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }

  return node;
}

export function clearEl(node) {
  if (!node) return;
  node.replaceChildren();
}

export function safeColorHex(value, fallback = '#E5B869') {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return SAFE_HEX_RE.test(trimmed) ? trimmed : fallback;
}

export function safeHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Reconciles keyed table rows without wiping focus/scroll on unchanged rows.
 */
export function patchKeyedRows(tbody, items, keyFn, renderRow, emptyMessage, colspan) {
  if (!tbody) return;
  const list = Array.isArray(items) ? items : [];

  if (list.length === 0) {
    tbody.replaceChildren(
      el('tr', { className: 'table-empty-row' }, [
        el('td', { colSpan: colspan, className: 'table-empty-cell' }, [emptyMessage])
      ])
    );
    return;
  }

  const existingByKey = new Map();
  for (const row of Array.from(tbody.children)) {
    const rowKey = row.getAttribute('data-row-key');
    if (rowKey) existingByKey.set(rowKey, row);
  }

  const nextNodes = [];
  const nextKeys = new Set();

  for (const item of list) {
    const key = String(keyFn(item));
    nextKeys.add(key);
    const existing = existingByKey.get(key) || null;
    const row = renderRow(item, existing);
    row.setAttribute('data-row-key', key);
    nextNodes.push(row);
  }

  // Remove stale rows
  for (const [key, row] of existingByKey.entries()) {
    if (!nextKeys.has(key)) row.remove();
  }

  // Remove non-keyed placeholder rows (skeleton/empty)
  for (const child of Array.from(tbody.children)) {
    if (!child.getAttribute('data-row-key')) child.remove();
  }

  // Insert or reorder cleanly
  for (let i = 0; i < nextNodes.length; i++) {
    const target = nextNodes[i];
    const currentAtIndex = tbody.children[i];
    if (currentAtIndex !== target) {
      tbody.insertBefore(target, currentAtIndex || null);
    }
  }
}

export function debounce(fn, waitMs = 250) {
  let timerId = null;
  function debounced(...args) {
    clearTimeout(timerId);
    timerId = setTimeout(() => {
      timerId = null;
      fn(...args);
    }, waitMs);
  }
  debounced.cancel = () => {
    clearTimeout(timerId);
    timerId = null;
  };
  return debounced;
}

export function formatDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('es-MX', {
    dateStyle: 'short',
    timeStyle: 'short'
  });
}

export function formatNumber(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return num.toLocaleString('es-MX');
}
