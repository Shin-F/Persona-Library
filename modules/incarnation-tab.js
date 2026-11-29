/*
 * Persona Library — Incarnations gallery tab (local, unofficial addition).
 *
 * Adds a fifth tab to the persona detail modal showing every incarnation of
 * the open persona as a tile: portrait, name and tag. Clicking a tile
 * switches to that incarnation through the gallery's own switchIncarnation()
 * so its unsaved-changes guard and re-render behavior are preserved.
 *
 * Deliberately a standalone module rather than an edit to gallery.js:
 * it only relies on public surfaces (stAdapter's incarnation methods, the
 * gallery instance from library-bridge.js) and the modal's own class names:
 *   .pl-detail-tabs / .pl-detail-tab / .pl-detail-body / .pl-detail-hero-wrap
 * If a future Persona Library version changes those, this is the only file
 * that needs touching.
 */

import { stAdapter } from './st-adapter.js';
import { incarnationLabel } from './persona-menu.js';
import { getLibrary, onLibraryChanged } from './library-bridge.js';

const INC_KEY = 'personaLibraryIncarnations';
const TAB_CLASS = 'pl-inc-tab';
const PANEL_CLASS = 'pl-inc-view';
const LOG = '[PersonaLibrary] incarnation tab:';

const el = (tag, props = {}, children = []) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of [].concat(children)) if (c) node.append(c);
  return node;
};

/* ------------------------------------------------------------------ *
 *  Finding each incarnation's portrait
 * ------------------------------------------------------------------ */

const IMG_EXT = /\.(png|jpe?g|webp|gif|avif|bmp)(?:[?#].*)?$/i;
// Keys worth checking before a generic deep scan.
const IMG_KEYS = [
  'image', 'imageUrl', 'imageURL', 'portrait', 'portraitUrl', 'portraitURL',
  'avatar', 'avatarUrl', 'avatarURL', 'thumb', 'thumbnail', 'photo',
  'picture', 'src', 'dataUrl', 'dataURL', 'base64', 'b64', 'data',
];

/** Turns a stored value into something an <img> can use, or null. */
function asImageUrl(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v) return null;
  if (v.startsWith('data:image/')) return v;
  if (/^https?:\/\//i.test(v)) {
    // Only trust full URLs that clearly point at an image.
    return IMG_EXT.test(v) || /\/User%20Avatars\/|\/User Avatars\//.test(v) ? v : null;
  }
  if (IMG_EXT.test(v) && !v.includes(' ')) {
    return v.startsWith('/') ? v : `/${v.replace(/^\.?\//, '')}`;
  }
  // A raw base64 payload with no data: prefix (some snapshot formats do this).
  if (v.length > 512 && /^[A-Za-z0-9+/=\r\n]+$/.test(v)) {
    return `data:image/png;base64,${v.replace(/\s+/g, '')}`;
  }
  return null;
}

/** Depth-limited search for an image-looking value inside a snapshot object. */
function findImage(obj, depth = 0, seen = new Set()) {
  if (!obj || depth > 5) return null;
  if (typeof obj === 'string') return asImageUrl(obj);
  if (typeof obj !== 'object') return null;
  if (seen.has(obj)) return null;
  seen.add(obj);

  if (Array.isArray(obj)) {
    for (const v of obj) {
      const hit = findImage(v, depth + 1, seen);
      if (hit) return hit;
    }
    return null;
  }

  for (const k of IMG_KEYS) {
    if (k in obj) {
      const hit = findImage(obj[k], depth + 1, seen);
      if (hit) return hit;
    }
  }
  for (const [k, v] of Object.entries(obj)) {
    if (/desc|content|text|name|title|tag|label|key\b/i.test(k)) continue;
    const hit = findImage(v, depth + 1, seen);
    if (hit) return hit;
  }
  return null;
}

/** The raw stored record for one persona's incarnations, if any. */
function rawIncarnationRecord(personaId) {
  try {
    const c = globalThis.SillyTavern?.getContext?.();
    return c?.extensionSettings?.[INC_KEY]?.[personaId] ?? null;
  } catch {
    return null;
  }
}

function rawSlot(personaId, key) {
  const rec = rawIncarnationRecord(personaId);
  const slots = Array.isArray(rec?.slots) ? rec.slots : [];
  return slots.find((s) => s?.key === key) ?? null;
}

const warned = new Set();

function portraitFor(personaId, inc, persona) {
  // The live incarnation's portrait is just the persona's current avatar.
  if (inc.active) {
    return stAdapter.avatarUrl?.(personaId) ?? persona?.image ?? null;
  }

  // 1. Anything the incarnation list itself exposes.
  const fromList = findImage(inc);
  if (fromList) return fromList;

  // 2. The parked snapshot in extension settings (its own portrait copy).
  const fromSlot = findImage(rawSlot(personaId, inc.key));
  if (fromSlot) return fromSlot;

  if (!warned.has(inc.key)) {
    warned.add(inc.key);
    console.debug(LOG, 'no stored portrait found for incarnation', inc.key,
      '— raw record:', rawIncarnationRecord(personaId));
  }
  return null;
}

/* ------------------------------------------------------------------ *
 *  Rendering
 * ------------------------------------------------------------------ */

function readIncs(personaId) {
  if (!personaId) return null;
  try {
    return stAdapter.getPersonaIncarnations?.(personaId) ?? null;
  } catch (e) {
    console.warn(LOG, 'getPersonaIncarnations failed', e);
    return null;
  }
}

let busy = false;

async function choose(personaId, inc) {
  if (busy || inc.active) return;

  const lib = getLibrary();
  const run = lib?.switchIncarnation
    ? () => lib.switchIncarnation(personaId, inc.key)
    : stAdapter.switchPersonaIncarnation
      ? () => stAdapter.switchPersonaIncarnation(personaId, inc.key)
      : null;

  if (!run) {
    globalThis.toastr?.warning?.('This Persona Library build does not expose incarnation switching.', 'Persona Library');
    return;
  }

  busy = true;
  sync(true); // redraw with the busy dimming
  try {
    await run();
  } catch (e) {
    console.error(LOG, 'switch failed', e);
    globalThis.toastr?.error?.(e?.message || 'Could not switch incarnation.', 'Persona Library');
  } finally {
    busy = false;
    schedule(30);
    setTimeout(() => schedule(0), 450); // in case the switch settles late
  }
}

function renderPanel(personaId, fallbackName) {
  const incs = readIncs(personaId);
  const list = incs?.list?.length
    ? incs.list
    : [{ key: 'main', name: fallbackName || personaId || '', tag: '', active: true, isOriginal: true }];

  const grid = el('div', { class: 'pl-inc-grid' });
  for (const inc of list) {
    const src = portraitFor(personaId, inc, null);
    const frame = el('span', { class: 'pl-inc-card-frame' }, [
      src
        ? el('img', { src, alt: incarnationLabel(inc), loading: 'lazy', decoding: 'async' })
        : el('i', { class: 'fa-solid fa-layer-group' }),
    ]);

    grid.append(el('button', {
      class: `pl-inc-card${inc.active ? ' active' : ''}${busy ? ' busy' : ''}`,
      type: 'button',
      title: inc.active ? `${incarnationLabel(inc)} — active` : `Switch to ${incarnationLabel(inc)}`,
      onclick: () => choose(personaId, inc),
    }, [
      frame,
      el('span', { class: 'pl-inc-card-name', text: inc.name || personaId || 'Unnamed' }),
      inc.tag ? el('span', { class: 'pl-inc-card-tag', text: inc.tag }) : null,
    ]));
  }

  const lib = getLibrary();
  const toolbar = el('div', { class: 'pl-inc-toolbar' }, [
    el('span', {
      text: list.length > 1
        ? `${list.length} incarnations — click one to switch.`
        : 'No other incarnations yet.',
    }),
    lib?.manageIncarnations && personaId
      ? el('button', {
          class: 'pl-btn', type: 'button', text: 'Manage incarnations…',
          onclick: () => lib.manageIncarnations(personaId),
        })
      : null,
  ]);

  return el('div', { class: PANEL_CLASS }, [toolbar, grid]);
}

/* ------------------------------------------------------------------ *
 *  Finding the open persona
 * ------------------------------------------------------------------ */

let lastTileId = null;

function normUrl(u) {
  try {
    return decodeURIComponent(String(u))
      .replace(/^https?:\/\/[^/]+/i, '')
      .split('?')[0].split('#')[0];
  } catch {
    return String(u).split('?')[0];
  }
}

function headerName(detail) {
  const title = detail.querySelector('.pl-detail-header-title');
  if (!title) return '';
  const input = title.querySelector('.pl-name-input');
  const raw = input?.value || title.textContent || '';
  return raw.replace(/\bACTIVE\b/g, '').trim();
}

function personaIdFor(detail) {
  const host = detail.closest('#persona-library-host') ?? document;

  // Normally the open persona is the highlighted tile in the grid.
  const selected = host.querySelector('.pl-tile.pl-selected[data-pl-id]');
  if (selected) return selected.getAttribute('data-pl-id');

  // Fallback: match the hero image against the adapter's persona list.
  const heroSrc = detail.querySelector('.pl-detail-hero')?.getAttribute('src');
  if (heroSrc) {
    const want = normUrl(heroSrc);
    const personas = stAdapter.getPersonas?.() ?? [];
    const byImage = personas.find((p) => p.image && normUrl(p.image) === want);
    if (byImage) return byImage.id;
  }

  // Fallback: match the header name.
  const name = headerName(detail);
  if (name) {
    const personas = stAdapter.getPersonas?.() ?? [];
    const byName = personas.find((p) => (p.name ?? '').trim() === name);
    if (byName) return byName.id;
  }

  // Last resort: the most recently clicked tile, if it still exists.
  if (lastTileId) {
    const personas = stAdapter.getPersonas?.() ?? [];
    if (personas.some((p) => p.id === lastTileId)) return lastTileId;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 *  Mounting the tab into the modal
 * ------------------------------------------------------------------ */

let mounted = false;
let timer = null;
let revision = 0;
let wanted = false;
let lastDetail = null;
let lastPid = null;
let unsubBridge = null;

function removePanel(body) {
  for (const child of [...body.children]) {
    if (child.classList.contains(PANEL_CLASS)) {
      child.remove();
      continue;
    }
    if (child.style.display === 'none') child.style.display = '';
  }
}

function sync(force = false) {
  if (force) revision++;

  const detail = document.querySelector('#persona-library-host .pl-detail:not([hidden])');
  if (!detail) {
    if (lastDetail) {
      wanted = false;
      lastDetail = null;
      lastPid = null;
    }
    return;
  }

  const tabs = detail.querySelector('.pl-detail-tabs');
  const body = detail.querySelector('.pl-detail-body');
  if (!tabs || !body) return;

  const pid = personaIdFor(detail);
  // Opening a different persona goes back to the gallery's own tab.
  if (pid && lastPid && pid !== lastPid) wanted = false;
  if (pid) lastPid = pid;
  lastDetail = detail;

  let btn = tabs.querySelector(`.${TAB_CLASS}`);
  if (!btn) {
    btn = el('button', { class: `pl-detail-tab ${TAB_CLASS}`, type: 'button', text: 'Incarnations' });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      wanted = true;
      sync(true);
    });
    tabs.append(btn);
  }

  const n = readIncs(pid)?.list?.length ?? 1;
  const label = n > 1 ? `Incarnations (${n})` : 'Incarnations';
  if (btn.textContent !== label) btn.textContent = label;

  if (!wanted) {
    if (btn.classList.contains('active')) btn.classList.remove('active');
    if (body.querySelector(`.${PANEL_CLASS}`)) removePanel(body);
    return;
  }

  for (const t of tabs.querySelectorAll('.pl-detail-tab')) {
    t.classList.toggle('active', t === btn);
  }

  const hero = body.querySelector('.pl-detail-hero-wrap');
  for (const child of body.children) {
    if (child === hero || child.classList.contains(PANEL_CLASS)) continue;
    if (child.style.display !== 'none') child.style.display = 'none';
  }

  const incs = readIncs(pid);
  const stamp = [
    pid ?? '',
    revision,
    JSON.stringify((incs?.list ?? []).map((i) => [i.key, i.name, i.tag, !!i.active])),
  ].join('|');

  let panel = body.querySelector(`.${PANEL_CLASS}`);
  if (!panel || panel.dataset.stamp !== stamp) {
    const next = pid
      ? renderPanel(pid, headerName(detail))
      : el('div', { class: PANEL_CLASS }, [
          el('div', { class: 'pl-empty', text: 'Could not tell which persona this is — close and reopen the persona.' }),
        ]);
    next.dataset.stamp = stamp;
    if (panel) panel.replaceWith(next);
    else body.append(next);
    panel = next;
  }
  if (panel.style.display === 'none') panel.style.display = '';
}

function schedule(delay = 90) {
  if (!mounted || timer) return;
  timer = setTimeout(() => {
    timer = null;
    try {
      sync();
    } catch (e) {
      console.warn(LOG, 'sync failed', e);
    }
  }, delay);
}

function onDocClick(e) {
  const tile = e.target?.closest?.('.pl-tile[data-pl-id]');
  if (tile) lastTileId = tile.getAttribute('data-pl-id');

  const tab = e.target?.closest?.('.pl-detail-tab');
  if (tab && !tab.classList.contains(TAB_CLASS) && wanted) {
    // The person picked one of the gallery's own tabs.
    wanted = false;
    const body = lastDetail?.querySelector('.pl-detail-body');
    if (body) removePanel(body);
  }
}

export function mountIncarnationTab() {
  if (mounted) return;
  mounted = true;
  document.addEventListener('click', onDocClick, true);

  const observer = new MutationObserver(() => schedule());
  observer.observe(document.body, { childList: true, subtree: true });

  unsubBridge = onLibraryChanged(() => schedule(30));
  schedule(0);
}

export function unmountIncarnationTab() {
  if (!mounted) return;
  mounted = false;
  document.removeEventListener('click', onDocClick, true);
  unsubBridge?.();
  unsubBridge = null;
  clearTimeout(timer);
  timer = null;
  document.querySelectorAll(`.${TAB_CLASS}`).forEach((n) => n.remove());
  document.querySelectorAll(`.${PANEL_CLASS}`).forEach((n) => n.remove());
  wanted = false;
  lastDetail = null;
  lastPid = null;
}
