'use strict';

/* =====================================================================
   Prospectos: mini CRM personal (PWA, vanilla JS, sin dependencias)
   Módulos: utilidades · Phone · Store · estado · UI (vistas, diálogos)
   ===================================================================== */

const ESTADOS = ['Nuevo', 'Contactado', 'Respondió', 'Reunión', 'Cerrado', 'Descartado'];
const RESPONDIERON = new Set(['Respondió', 'Reunión', 'Cerrado']);
const DIAS_SEGUIMIENTO = 2;
const BACKUP_VERSION = 1;
const DEFAULT_SETTINGS = {
  metaDiaria: 20,
  codigoArea: '11',
  plantilla: 'Hola! ¿Cómo andan en {negocio}? Armo páginas web para negocios de {rubro} y se me ocurrieron un par de ideas para ustedes. ¿Les cuento?'
};

/* ---------------------------- Utilidades ---------------------------- */

const $ = (sel, root = document) => root.querySelector(sel);

/** Escapa texto del usuario antes de meterlo en innerHTML (evita XSS). */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/** Fecha local como YYYY-MM-DD (no UTC: a la noche UTC ya es "mañana"). */
function todayStr(date = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

function daysAgoStr(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return todayStr(d);
}

function daysSince(dayStr) {
  const [y, m, d] = dayStr.split('-').map(Number);
  const then = new Date(y, m - 1, d);
  const [ty, tm, td] = todayStr().split('-').map(Number);
  return Math.round((new Date(ty, tm - 1, td) - then) / 86400000);
}

function contactoLabel(dayStr) {
  if (!dayStr) return 'Sin contactar';
  const n = daysSince(dayStr);
  if (n <= 0) return 'Último contacto: hoy';
  if (n === 1) return 'Último contacto: ayer';
  return `Último contacto: hace ${n} días`;
}

/** Minúsculas y sin tildes, para buscar "panaderia" y encontrar "Panadería". */
function fold(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function badgeClass(estado) {
  return 'b-' + fold(estado);
}

function plural(n, uno, varios) {
  return `${n} ${n === 1 ? uno : varios}`;
}

function pct(part, total) {
  return total ? Math.round((part * 100) / total) : 0;
}

/* ------------------------------ Teléfono ----------------------------- */

const Phone = {
  /**
   * Convierte formatos argentinos comunes al que pide wa.me: 549 + área + número (10 dígitos).
   * Acepta +54, 54, 9, 0 de larga distancia, el 15 de celular y espacios/guiones/paréntesis.
   * Devuelve null si no puede armar un número válido.
   */
  normalize(input, codigoArea) {
    let d = String(input || '').replace(/\D/g, '');
    if (!d) return null;
    if (d.startsWith('00')) d = d.slice(2);                // 0054...
    // Solo tratamos "54" como código de país si el largo lo justifica:
    // un número local de 8 dígitos también podría empezar con 54.
    if (d.startsWith('54') && d.length >= 12) {
      d = d.slice(2);
      if (d.startsWith('9')) d = d.slice(1);
    }
    if (d.startsWith('0')) d = d.slice(1);                 // 011..., 0351...

    const area = String(codigoArea || '');
    if (d.length === 12) {
      // área (2 a 4 dígitos) + 15 + número: sacamos el 15 donde corresponda
      for (const len of [2, 3, 4]) {
        if (d.substr(len, 2) === '15') { d = d.slice(0, len) + d.slice(len + 2); break; }
      }
    } else if (d.startsWith('15') && d.length === 12 - area.length) {
      d = area + d.slice(2);                               // 15 + número, sin característica
    } else if (d.length === 10 - area.length) {
      d = area + d;                                        // número local sin característica
    }

    // Los números nacionales tienen 10 dígitos y las características empiezan con 1, 2 o 3.
    if (d.length !== 10 || !/^[1-3]/.test(d)) return null;
    return '549' + d;
  },

  format(normalized) {
    return normalized ? '+54 9 ' + normalized.slice(3) : '';
  }
};

/* ---------------------- Almacenamiento (IndexedDB) ------------------- */

const Store = (() => {
  const DB_NAME = 'prospectos-db';
  const DB_VERSION = 1;
  const LS_KEY = 'prospectos-data';
  let db = null;
  let mode = 'idb';

  function openIdb() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window) || !window.indexedDB) return reject(new Error('IndexedDB no disponible'));
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { return reject(e); }
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('prospects')) d.createObjectStore('prospects', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  /** Ejecuta fn dentro de una transacción y resuelve cuando la transacción termina (no antes). */
  function tx(stores, txMode, fn) {
    return new Promise((resolve, reject) => {
      let result;
      const t = db.transaction(stores, txMode);
      const req = fn(t);
      if (req) req.onsuccess = () => { result = req.result; };
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transacción cancelada'));
    });
  }

  // Respaldo en localStorage: se guarda todo junto en una sola clave.
  function lsRead() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      const data = raw ? JSON.parse(raw) : null;
      if (data && typeof data === 'object') return { prospects: data.prospects || {}, meta: data.meta || {} };
    } catch (e) { /* datos corruptos: arrancamos vacíos */ }
    return { prospects: {}, meta: {} };
  }
  function lsWrite(data) {
    localStorage.setItem(LS_KEY, JSON.stringify(data)); // puede tirar QuotaExceededError
  }

  return {
    get mode() { return mode; },

    async init() {
      try {
        db = await openIdb();
        mode = 'idb';
      } catch (e) {
        db = null;
        mode = 'localStorage';
      }
      return mode;
    },

    async getAll() {
      if (mode === 'idb') return tx('prospects', 'readonly', t => t.objectStore('prospects').getAll());
      return Object.values(lsRead().prospects);
    },

    async put(p) {
      if (mode === 'idb') return tx('prospects', 'readwrite', t => { t.objectStore('prospects').put(p); });
      const data = lsRead(); data.prospects[p.id] = p; lsWrite(data);
    },

    async putMany(list) {
      if (mode === 'idb') {
        return tx('prospects', 'readwrite', t => { const s = t.objectStore('prospects'); list.forEach(p => s.put(p)); });
      }
      const data = lsRead(); list.forEach(p => { data.prospects[p.id] = p; }); lsWrite(data);
    },

    async remove(id) {
      if (mode === 'idb') return tx('prospects', 'readwrite', t => { t.objectStore('prospects').delete(id); });
      const data = lsRead(); delete data.prospects[id]; lsWrite(data);
    },

    async getMeta(key) {
      if (mode === 'idb') return tx('meta', 'readonly', t => t.objectStore('meta').get(key));
      return lsRead().meta[key];
    },

    async setMeta(key, value) {
      if (mode === 'idb') return tx('meta', 'readwrite', t => { t.objectStore('meta').put(value, key); });
      const data = lsRead(); data.meta[key] = value; lsWrite(data);
    },

    /** Reemplaza todo en una sola transacción: si algo falla, no queda nada a medias. */
    async replaceAll(prospects, settings) {
      if (mode === 'idb') {
        return tx(['prospects', 'meta'], 'readwrite', t => {
          const s = t.objectStore('prospects');
          s.clear();
          prospects.forEach(p => s.put(p));
          t.objectStore('meta').put(settings, 'settings');
        });
      }
      const data = lsRead();
      data.prospects = {};
      prospects.forEach(p => { data.prospects[p.id] = p; });
      data.meta.settings = settings;
      lsWrite(data);
    }
  };
})();

/* ------------------------------ Estado ------------------------------- */

const state = {
  prospects: [],
  settings: { ...DEFAULT_SETTINGS },
  contador: { fecha: todayStr(), enviados: 0 },
  view: 'hoy',
  editingId: null,
  waId: null
};

/** El contador es "del día": si cambió la fecha, arranca de cero. */
function contadorHoy() {
  if (state.contador.fecha !== todayStr()) state.contador = { fecha: todayStr(), enviados: 0 };
  return state.contador;
}

async function sumarContador(delta) {
  const c = contadorHoy();
  c.enviados = Math.max(0, c.enviados + delta);
  await Store.setMeta('contador', c);
}

function upsertLocal(p) {
  const i = state.prospects.findIndex(x => x.id === p.id);
  if (i >= 0) state.prospects[i] = p; else state.prospects.push(p);
}

/** Hoy: Contactado hace 2+ días sin respuesta, y todos los Nuevo. */
function esPendiente(p) {
  if (p.estado === 'Nuevo') return true;
  if (p.estado === 'Contactado') return !p.ultimoContacto || daysSince(p.ultimoContacto) >= DIAS_SEGUIMIENTO;
  return false;
}

/** Fecha que define la antigüedad: último contacto, o la fecha de alta si nunca se contactó. */
function fechaReferencia(p) {
  return p.ultimoContacto || todayStr(new Date(p.creado || 0));
}

function fueContactado(p) {
  if (p.estado === 'Nuevo') return false;
  if (p.estado === 'Descartado') return Boolean(p.ultimoContacto);
  return true;
}

/* ---------------------------- Feedback UI ---------------------------- */

let toastTimer = null;

/** Mensaje visible. Si hay un diálogo abierto, el toast va adentro para que no quede tapado. */
function showToast(msg, type = 'info', ms = 3000) {
  const el = $('#toast');
  const openDialogs = document.querySelectorAll('dialog[open]');
  const host = openDialogs.length ? openDialogs[openDialogs.length - 1] : document.body;
  if (el.parentNode !== host) host.appendChild(el);
  el.textContent = msg;
  el.className = 'toast' + (type === 'error' ? ' error' : '');
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, type === 'error' ? 6000 : ms);
}

function showError(contexto, err) {
  const detalle = err && err.name === 'QuotaExceededError' ? ' (no queda espacio en el teléfono)' : '';
  showToast(`${contexto}${detalle}. Probá de nuevo; si sigue fallando, exportá un backup.`, 'error');
}

function showNotice(html) {
  const n = $('#notice');
  n.innerHTML = html;
  n.hidden = false;
}

/* ------------------------------ Render ------------------------------- */

const WA_ICON = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12a9 9 0 0 1-13.3 7.9L3 21l1.1-4.6A9 9 0 1 1 21 12z"/></svg>';

function cardHtml(p) {
  const rubro = p.rubro ? `<span>${escapeHtml(p.rubro)}</span>` : '';
  const waAttrs = p.telefono
    ? `aria-label="WhatsApp a ${escapeHtml(p.negocio)}"`
    : 'disabled aria-label="Sin teléfono"';
  return `<li class="card">
    <button class="card-main" type="button" data-edit="${escapeHtml(p.id)}">
      <span class="card-title">${escapeHtml(p.negocio)}</span>
      <span class="card-sub">${rubro}<span class="badge ${badgeClass(p.estado)}">${escapeHtml(p.estado)}</span></span>
      <span class="card-meta">${escapeHtml(contactoLabel(p.ultimoContacto))}</span>
    </button>
    <button class="card-wa" type="button" data-wa="${escapeHtml(p.id)}" ${waAttrs}>${WA_ICON}${p.telefono ? 'Escribir' : 'Sin tel.'}</button>
  </li>`;
}

function emptyHtml(msg, conDemo) {
  const demo = conDemo ? '<button class="btn btn-primary" type="button" data-demo>Cargar datos de prueba</button>' : '';
  return `<li class="empty"><p>${msg}</p>${demo}</li>`;
}

function renderCounter() {
  const c = contadorHoy();
  const meta = state.settings.metaDiaria;
  const p = Math.min(100, pct(c.enviados, meta));
  const done = c.enviados >= meta;
  $('#counter').innerHTML = `
    <div class="counter-top">
      <span>Mensajes enviados hoy</span>
      <strong>${c.enviados} / ${meta}</strong>
    </div>
    <div class="bar" role="progressbar" aria-label="Progreso de la meta diaria" aria-valuemin="0" aria-valuemax="${meta}" aria-valuenow="${c.enviados}">
      <div class="bar-fill${done ? ' done' : ''}" style="width:${p}%"></div>
    </div>
    <div class="counter-actions">
      <button class="btn btn-sm" type="button" data-count="-1" aria-label="Restar un mensaje">−1</button>
      <span class="muted small">${done ? '¡Meta cumplida! 💪' : `Te faltan ${meta - c.enviados}`}</span>
      <button class="btn btn-sm" type="button" data-count="1" aria-label="Sumar un mensaje">+1</button>
    </div>`;
}

function renderHoy() {
  renderCounter();
  const list = $('#list-hoy');
  if (!state.prospects.length) {
    list.innerHTML = emptyHtml('Todavía no cargaste prospectos. Tocá <b>+ Nuevo</b> para agregar el primero.', true);
    return;
  }
  const pendientes = state.prospects
    .filter(esPendiente)
    .sort((a, b) => fechaReferencia(a).localeCompare(fechaReferencia(b)));
  list.innerHTML = pendientes.length
    ? pendientes.map(cardHtml).join('')
    : emptyHtml('No tenés seguimientos pendientes hoy. Aprovechá para cargar prospectos nuevos.', false);
}

function renderRubroOptions() {
  const rubros = [...new Set(state.prospects.map(p => p.rubro).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'es'));
  const sel = $('#filter-rubro');
  const actual = sel.value;
  sel.innerHTML = '<option value="">Todos los rubros</option>' +
    rubros.map(r => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
  sel.value = rubros.includes(actual) ? actual : '';
  $('#rubros-list').innerHTML = rubros.map(r => `<option value="${escapeHtml(r)}"></option>`).join('');
}

function renderProspectos() {
  renderRubroOptions();
  const q = fold($('#search').value.trim());
  const estado = $('#filter-estado').value;
  const rubro = $('#filter-rubro').value;
  const filtrados = state.prospects
    .filter(p => (!q || fold(p.negocio).includes(q)) && (!estado || p.estado === estado) && (!rubro || p.rubro === rubro))
    .sort((a, b) => a.negocio.localeCompare(b.negocio, 'es'));

  const list = $('#list-all');
  const count = $('#list-count');
  if (!state.prospects.length) {
    count.textContent = '';
    list.innerHTML = emptyHtml('Todavía no cargaste prospectos. Tocá <b>+ Nuevo</b> para agregar el primero.', true);
    return;
  }
  count.textContent = `${filtrados.length} de ${state.prospects.length} prospectos`;
  list.innerHTML = filtrados.length
    ? filtrados.map(cardHtml).join('')
    : emptyHtml('No hay prospectos que coincidan con la búsqueda o los filtros.', false);
}

function statLine(label, part, total) {
  const v = pct(part, total);
  return `<div class="stat-line">
    <span class="muted">${label}</span>
    <div class="bar"><div class="bar-fill" style="width:${v}%"></div></div>
    <b>${total ? v + '%' : '—'}</b>
  </div>`;
}

function renderStats() {
  const el = $('#stats');
  const all = state.prospects;
  if (!all.length) {
    el.innerHTML = '<div class="empty"><p>Cuando cargues y contactes prospectos, acá vas a ver tus números.</p></div>';
    return;
  }

  const total = { contactados: 0, respondieron: 0, cerrados: 0 };
  const porRubro = new Map();
  for (const p of all) {
    const key = p.rubro || 'Sin rubro';
    if (!porRubro.has(key)) porRubro.set(key, { rubro: key, total: 0, contactados: 0, respondieron: 0, cerrados: 0 });
    const r = porRubro.get(key);
    r.total++;
    if (fueContactado(p)) { r.contactados++; total.contactados++; }
    if (RESPONDIERON.has(p.estado)) { r.respondieron++; total.respondieron++; }
    if (p.estado === 'Cerrado') { r.cerrados++; total.cerrados++; }
  }

  const porEstado = ESTADOS.map(e => {
    const n = all.filter(p => p.estado === e).length;
    return `<div class="stat-line"><span class="muted">${e}</span><div class="bar"><div class="bar-fill" style="width:${pct(n, all.length)}%"></div></div><b>${n}</b></div>`;
  }).join('');

  const rubros = [...porRubro.values()]
    .sort((a, b) => b.contactados - a.contactados || a.rubro.localeCompare(b.rubro, 'es'))
    .map(r => `<div class="stat-row">
      <h3>${escapeHtml(r.rubro)}</h3>
      <div class="muted small">${plural(r.total, 'prospecto', 'prospectos')} · ${plural(r.contactados, 'contactado', 'contactados')} · ${plural(r.respondieron, 'respondió', 'respondieron')} · ${plural(r.cerrados, 'cerrado', 'cerrados')}</div>
      ${statLine('Respuesta', r.respondieron, r.contactados)}
      ${statLine('Cierre', r.cerrados, r.contactados)}
    </div>`).join('');

  el.innerHTML = `
    <div class="tiles">
      <div class="tile"><strong>${all.length}</strong><span>Prospectos</span></div>
      <div class="tile"><strong>${total.contactados}</strong><span>Contactados</span></div>
      <div class="tile"><strong>${total.contactados ? pct(total.respondieron, total.contactados) + '%' : '—'}</strong><span>Tasa de respuesta</span></div>
      <div class="tile"><strong>${total.contactados ? pct(total.cerrados, total.contactados) + '%' : '—'}</strong><span>Tasa de cierre</span></div>
    </div>
    <p class="muted small">Respuesta = Respondió, Reunión o Cerrado sobre contactados. Cierre = Cerrado sobre contactados.</p>
    <h2 class="section-title">Por rubro</h2>
    ${rubros}
    <h2 class="section-title">Por estado</h2>
    <div class="stat-row">${porEstado}</div>`;
}

function renderAll() {
  renderHoy();
  renderProspectos();
  renderStats();
}

/* ---------------------------- Navegación ----------------------------- */

const VIEW_TITLES = { hoy: 'Hoy', prospectos: 'Prospectos', stats: 'Estadísticas' };

function showView(name) {
  state.view = name;
  for (const v of Object.keys(VIEW_TITLES)) $('#view-' + v).hidden = v !== name;
  document.querySelectorAll('.tab').forEach(t => {
    const active = t.dataset.view === name;
    t.classList.toggle('active', active);
    if (active) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  $('#view-title').textContent = VIEW_TITLES[name];
  $('#fab').hidden = name === 'stats';
  window.scrollTo(0, 0);
}

/* ----------------------------- Diálogos ------------------------------ */
/* Cada diálogo abierto agrega una entrada al historial, así el botón
   "atrás" de Android cierra el diálogo en vez de salir de la app. */

function openDialog(dlg) {
  dlg.showModal();
  history.pushState({ dlg: dlg.id }, '');
}

function initDialogs() {
  document.querySelectorAll('dialog').forEach(dlg => {
    dlg.addEventListener('close', () => {
      if (history.state && history.state.dlg === dlg.id) history.back();
    });
    // Tocar fuera de la hoja inferior la cierra
    if (dlg.classList.contains('dlg-sheet')) {
      dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
    }
  });
  window.addEventListener('popstate', () => {
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
  });
  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-close]');
    if (btn) btn.closest('dialog').close();
  });
}

/* -------------------------- Formulario alta -------------------------- */

function openForm(id) {
  const form = $('#form-prospecto');
  const p = id ? state.prospects.find(x => x.id === id) : null;
  state.editingId = p ? p.id : null;
  form.reset();
  $('#form-title').textContent = p ? 'Editar prospecto' : 'Nuevo prospecto';
  $('#btn-delete').hidden = !p;
  $('#err-negocio').hidden = true;
  form.ultimoContacto.max = todayStr();
  if (p) {
    form.negocio.value = p.negocio;
    form.rubro.value = p.rubro;
    form.telefono.value = p.telefonoOriginal || p.telefono;
    form.estado.value = p.estado;
    form.ultimoContacto.value = p.ultimoContacto || '';
    form.notas.value = p.notas;
  } else {
    form.estado.value = 'Nuevo';
  }
  updateTelPreview();
  openDialog($('#dlg-form'));
}

function updateTelPreview() {
  const raw = $('#form-prospecto').telefono.value.trim();
  const el = $('#tel-preview');
  if (!raw) { el.textContent = ''; el.className = 'muted'; return; }
  const n = Phone.normalize(raw, state.settings.codigoArea);
  el.textContent = n ? `WhatsApp: ${Phone.format(n)}` : 'No reconozco el número. Probá con característica, ej: 351 15 456-7890.';
  el.className = n ? 'muted' : 'error';
}

async function onSubmitForm(e) {
  e.preventDefault();
  const f = e.target;
  const negocio = f.negocio.value.trim();
  if (!negocio) {
    $('#err-negocio').hidden = false;
    f.negocio.focus();
    return;
  }
  const telRaw = f.telefono.value.trim();
  const telefono = telRaw ? Phone.normalize(telRaw, state.settings.codigoArea) : '';
  if (telefono === null) {
    f.telefono.focus();
    updateTelPreview();
    return;
  }
  const estado = ESTADOS.includes(f.estado.value) ? f.estado.value : 'Nuevo';
  let ultimoContacto = f.ultimoContacto.value || null;
  if (!ultimoContacto && estado === 'Contactado') ultimoContacto = todayStr();

  const prev = state.editingId ? state.prospects.find(x => x.id === state.editingId) : null;
  const now = Date.now();
  const p = {
    id: prev ? prev.id : uid(),
    negocio,
    rubro: f.rubro.value.trim(),
    telefono,
    telefonoOriginal: telRaw,
    notas: f.notas.value.trim(),
    estado,
    ultimoContacto,
    creado: prev ? prev.creado : now,
    actualizado: now
  };
  try {
    await Store.put(p);
    upsertLocal(p);
    $('#dlg-form').close();
    renderAll();
    showToast(prev ? 'Cambios guardados' : 'Prospecto agregado');
  } catch (err) {
    showError('No se pudo guardar el prospecto', err);
  }
}

async function onDelete() {
  const p = state.prospects.find(x => x.id === state.editingId);
  if (!p || !confirm(`¿Eliminar "${p.negocio}"? No se puede deshacer.`)) return;
  try {
    await Store.remove(p.id);
    state.prospects = state.prospects.filter(x => x.id !== p.id);
    $('#dlg-form').close();
    renderAll();
    showToast('Prospecto eliminado');
  } catch (err) {
    showError('No se pudo eliminar el prospecto', err);
  }
}

/* ----------------------------- WhatsApp ------------------------------ */

function fillTemplate(tpl, p) {
  return tpl.replace(/\{negocio\}/g, p.negocio).replace(/\{rubro\}/g, p.rubro || 'tu rubro');
}

function openWa(id) {
  const p = state.prospects.find(x => x.id === id);
  if (!p || !p.telefono) return;
  state.waId = id;
  $('#wa-title').textContent = `Mensaje para ${p.negocio}`; // textContent: no interpreta HTML
  $('#wa-text').value = fillTemplate(state.settings.plantilla, p);
  $('#wa-step1').hidden = false;
  $('#wa-step2').hidden = true;
  const avanzado = !['Nuevo', 'Contactado', 'Descartado'].includes(p.estado);
  $('#wa-step2-text').textContent = avanzado
    ? `Actualizo la fecha de último contacto a hoy (queda en "${p.estado}") y sumo 1 al contador.`
    : 'Si me decís que sí, lo marco como "Contactado" con fecha de hoy y sumo 1 al contador.';
  openDialog($('#dlg-wa'));
}

function onWaOpen() {
  const p = state.prospects.find(x => x.id === state.waId);
  if (!p) return;
  const url = `https://wa.me/${p.telefono}?text=${encodeURIComponent($('#wa-text').value)}`;
  window.open(url, '_blank', 'noopener');
  // Al volver de WhatsApp el usuario ve la pregunta de confirmación.
  $('#wa-step1').hidden = true;
  $('#wa-step2').hidden = false;
}

async function onWaConfirm() {
  const p = state.prospects.find(x => x.id === state.waId);
  $('#dlg-wa').close();
  if (!p) return;
  // No bajamos de estado a alguien que ya respondió o tiene reunión.
  const estado = ['Nuevo', 'Contactado', 'Descartado'].includes(p.estado) ? 'Contactado' : p.estado;
  const actualizado = { ...p, estado, ultimoContacto: todayStr(), actualizado: Date.now() };
  try {
    await Store.put(actualizado);
    upsertLocal(actualizado);
    await sumarContador(1);
    showToast(`${p.negocio}: contactado hoy ✔`);
  } catch (err) {
    showError('No se pudo registrar el contacto', err);
  }
  renderAll();
}

/* --------------------------- Configuración --------------------------- */

function openSettings() {
  const f = $('#form-settings');
  f.metaDiaria.value = state.settings.metaDiaria;
  f.codigoArea.value = state.settings.codigoArea;
  f.plantilla.value = state.settings.plantilla;
  $('#err-settings').hidden = true;
  $('#storage-mode').textContent = Store.mode === 'idb'
    ? 'Tus datos se guardan en este teléfono (IndexedDB).'
    : 'Tus datos se guardan en este teléfono (modo alternativo: localStorage).';
  openDialog($('#dlg-settings'));
}

function validateSettings(s) {
  const meta = Number(s.metaDiaria);
  if (!Number.isInteger(meta) || meta < 1 || meta > 500) return 'La meta diaria tiene que ser un número entre 1 y 500.';
  if (!/^[1-3]\d{1,3}$/.test(String(s.codigoArea))) return 'El código de área tiene 2 a 4 dígitos, sin el 0 (ej: 11, 351, 2944).';
  if (typeof s.plantilla !== 'string' || !s.plantilla.trim()) return 'La plantilla no puede quedar vacía.';
  return null;
}

async function onSubmitSettings(e) {
  e.preventDefault();
  const f = e.target;
  const s = { metaDiaria: Number(f.metaDiaria.value), codigoArea: f.codigoArea.value.trim(), plantilla: f.plantilla.value.trim() };
  const err = validateSettings(s);
  const errEl = $('#err-settings');
  if (err) { errEl.textContent = err; errEl.hidden = false; return; }
  errEl.hidden = true;
  try {
    await Store.setMeta('settings', s);
    state.settings = s;
    renderAll();
    showToast('Configuración guardada');
  } catch (error) {
    showError('No se pudo guardar la configuración', error);
  }
}

/* ------------------------------- Backup ------------------------------ */

function exportBackup() {
  const data = {
    app: 'prospectos',
    version: BACKUP_VERSION,
    exportado: new Date().toISOString(),
    settings: state.settings,
    prospects: state.prospects
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `prospectos-backup-${todayStr()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  showToast(`Backup exportado: ${state.prospects.length} prospectos`);
}

/**
 * Valida un backup y devuelve los datos limpios (solo campos conocidos).
 * Tira un Error con un mensaje para mostrar si algo no cierra.
 */
function validateBackup(data) {
  if (!data || typeof data !== 'object' || data.app !== 'prospectos') {
    throw new Error('El archivo no es un backup de Prospectos.');
  }
  if (!Number.isInteger(data.version) || data.version > BACKUP_VERSION) {
    throw new Error('El backup es de una versión más nueva de la app. Actualizá la app y probá de nuevo.');
  }
  if (!Array.isArray(data.prospects)) throw new Error('Al backup le falta la lista de prospectos.');

  const ids = new Set();
  const isStr = v => typeof v === 'string';
  const prospects = data.prospects.map((p, i) => {
    const n = i + 1;
    if (!p || typeof p !== 'object') throw new Error(`El prospecto #${n} está dañado.`);
    if (!isStr(p.id) || !p.id) throw new Error(`Al prospecto #${n} le falta el id.`);
    if (ids.has(p.id)) throw new Error(`El id del prospecto #${n} está repetido.`);
    ids.add(p.id);
    if (!isStr(p.negocio) || !p.negocio.trim()) throw new Error(`Al prospecto #${n} le falta el nombre.`);
    if (!ESTADOS.includes(p.estado)) throw new Error(`El prospecto "${p.negocio}" tiene un estado inválido.`);
    for (const k of ['rubro', 'telefono', 'telefonoOriginal', 'notas']) {
      if (p[k] != null && !isStr(p[k])) throw new Error(`El campo ${k} de "${p.negocio}" no es texto.`);
    }
    if (p.telefono && !/^549\d{10}$/.test(p.telefono)) throw new Error(`El teléfono de "${p.negocio}" no es válido.`);
    if (p.ultimoContacto != null && !/^\d{4}-\d{2}-\d{2}$/.test(p.ultimoContacto)) {
      throw new Error(`La fecha de último contacto de "${p.negocio}" no es válida.`);
    }
    const creado = Number.isFinite(p.creado) ? p.creado : Date.now();
    return {
      id: p.id,
      negocio: p.negocio.trim(),
      rubro: p.rubro || '',
      telefono: p.telefono || '',
      telefonoOriginal: p.telefonoOriginal || '',
      notas: p.notas || '',
      estado: p.estado,
      ultimoContacto: p.ultimoContacto || null,
      creado,
      actualizado: Number.isFinite(p.actualizado) ? p.actualizado : creado
    };
  });

  let settings = state.settings;
  if (data.settings != null) {
    const s = { ...DEFAULT_SETTINGS, ...data.settings };
    const candidate = { metaDiaria: Number(s.metaDiaria), codigoArea: String(s.codigoArea), plantilla: s.plantilla };
    const err = validateSettings(candidate);
    if (err) throw new Error('La configuración del backup no es válida: ' + err);
    settings = candidate;
  }
  return { prospects, settings };
}

async function onImportFile(e) {
  const input = e.target;
  const file = input.files && input.files[0];
  input.value = ''; // permite volver a elegir el mismo archivo
  if (!file) return;
  let parsed;
  try {
    const text = await file.text();
    let raw;
    try { raw = JSON.parse(text); } catch { throw new Error('El archivo no es un JSON válido.'); }
    parsed = validateBackup(raw);
  } catch (err) {
    showToast(err.message, 'error');
    return;
  }
  const ok = confirm(
    `El backup tiene ${parsed.prospects.length} prospectos.\n` +
    `Vas a REEMPLAZAR los ${state.prospects.length} que tenés ahora. ¿Seguimos?`
  );
  if (!ok) return;
  try {
    await Store.replaceAll(parsed.prospects, parsed.settings);
    state.prospects = parsed.prospects;
    state.settings = parsed.settings;
    renderAll();
    $('#dlg-settings').close();
    showToast(`Backup importado: ${parsed.prospects.length} prospectos`);
  } catch (err) {
    showError('No se pudo importar el backup (tus datos anteriores quedaron igual)', err);
  }
}

/* -------------------------- Datos de prueba -------------------------- */

async function loadDemo() {
  if (!confirm('¿Cargar 5 prospectos de ejemplo? Se suman a los que ya tengas.')) return;
  const now = Date.now();
  const dia = 86400000;
  const demo = [
    { negocio: 'Panadería La Espiga', rubro: 'Panadería', tel: '011 15-2345-6789', estado: 'Nuevo', ultimo: null, creado: now - 4 * dia, notas: 'Tiene Instagram activo, sin web.' },
    { negocio: 'Peluquería Estilo & Co', rubro: 'Peluquería', tel: '+54 9 351 456-7890', estado: 'Contactado', ultimo: daysAgoStr(3), creado: now - 6 * dia, notas: 'Le interesa un sistema de turnos.' },
    { negocio: 'Taller Mecánico Don Rober', rubro: 'Taller mecánico', tel: '0261 15 456 7890', estado: 'Contactado', ultimo: daysAgoStr(5), creado: now - 9 * dia, notas: '' },
    { negocio: 'Veterinaria Patitas', rubro: 'Veterinaria', tel: '11-4567-8901', estado: 'Respondió', ultimo: daysAgoStr(1), creado: now - 7 * dia, notas: 'Pidió presupuesto. Mandar ejemplos.' },
    { negocio: 'Panadería San Martín', rubro: 'Panadería', tel: '15 3456-7890', estado: 'Nuevo', ultimo: null, creado: now - 1 * dia, notas: '' }
  ].map(d => ({
    id: uid(),
    negocio: d.negocio,
    rubro: d.rubro,
    telefono: Phone.normalize(d.tel, state.settings.codigoArea) || '',
    telefonoOriginal: d.tel,
    notas: d.notas,
    estado: d.estado,
    ultimoContacto: d.ultimo,
    creado: d.creado,
    actualizado: now
  }));
  try {
    await Store.putMany(demo);
    demo.forEach(upsertLocal);
    if ($('#dlg-settings').open) $('#dlg-settings').close();
    renderAll();
    showToast('Listo: cargué 5 prospectos de ejemplo');
  } catch (err) {
    showError('No se pudieron cargar los datos de prueba', err);
  }
}

/* --------------------------- Service worker -------------------------- */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  // Solo es "actualización" si ya había una versión controlando la página al abrirla.
  const habiaVersion = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('./sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const nuevo = reg.installing;
      if (!nuevo) return;
      nuevo.addEventListener('statechange', () => {
        if (nuevo.state === 'activated' && habiaVersion) {
          showNotice('<span>Hay una versión nueva de la app.</span><button class="btn btn-sm btn-primary" type="button" data-reload>Actualizar</button>');
        }
      });
    });
  }).catch(() => {
    showNotice('<span>No se pudo activar el modo sin conexión. La app funciona, pero necesita internet.</span>');
  });
}

/* ------------------------------ Arranque ----------------------------- */

function bindEvents() {
  document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => showView(t.dataset.view)));
  $('#btn-settings').addEventListener('click', openSettings);
  $('#fab').addEventListener('click', () => openForm(null));

  // Delegación: un solo listener para todas las tarjetas, botones de demo y contador.
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-edit],[data-wa],[data-demo],[data-count],[data-reload]');
    if (!t) return;
    if (t.dataset.edit) openForm(t.dataset.edit);
    else if (t.dataset.wa) openWa(t.dataset.wa);
    else if (t.hasAttribute('data-demo')) loadDemo();
    else if (t.dataset.count) {
      sumarContador(Number(t.dataset.count)).then(renderCounter).catch(err => showError('No se pudo actualizar el contador', err));
    } else if (t.hasAttribute('data-reload')) location.reload();
  });

  $('#form-prospecto').addEventListener('submit', onSubmitForm);
  $('#form-prospecto').telefono.addEventListener('input', updateTelPreview);
  $('#form-prospecto').negocio.addEventListener('input', () => { $('#err-negocio').hidden = true; });
  $('#btn-delete').addEventListener('click', onDelete);

  $('#wa-open').addEventListener('click', onWaOpen);
  $('#wa-yes').addEventListener('click', onWaConfirm);

  $('#form-settings').addEventListener('submit', onSubmitSettings);
  $('#btn-export').addEventListener('click', exportBackup);
  $('#btn-import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', onImportFile);

  $('#search').addEventListener('input', renderProspectos);
  $('#filter-estado').addEventListener('change', renderProspectos);
  $('#filter-rubro').addEventListener('change', renderProspectos);

  // Si la app queda abierta de un día para otro, al volver se recalcula "Hoy" y el contador.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderAll(); });
}

function fillEstadoSelects() {
  const opts = ESTADOS.map(e => `<option value="${e}">${e}</option>`).join('');
  $('#form-prospecto').estado.innerHTML = opts;
  $('#filter-estado').innerHTML = '<option value="">Todos los estados</option>' + opts;
}

async function init() {
  fillEstadoSelects();
  initDialogs();
  bindEvents();

  const mode = await Store.init();
  if (mode !== 'idb') {
    showNotice('<span>Este navegador no deja usar IndexedDB: guardo los datos en modo alternativo. Exportá backups seguido.</span>');
  }
  try {
    const [prospects, settings, contador] = await Promise.all([
      Store.getAll(), Store.getMeta('settings'), Store.getMeta('contador')
    ]);
    state.prospects = prospects || [];
    if (settings) state.settings = { ...DEFAULT_SETTINGS, ...settings };
    if (contador) state.contador = contador;
  } catch (err) {
    showError('No se pudieron leer tus datos guardados', err);
  }
  renderAll();

  // Pide que el navegador no borre los datos si el teléfono se queda sin espacio.
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  registerServiceWorker();
}

// Último recurso: cualquier error inesperado se muestra en pantalla, no solo en consola.
window.addEventListener('error', () => showToast('Ocurrió un error inesperado. Si algo no anda, cerrá y abrí la app.', 'error'));
window.addEventListener('unhandledrejection', () => showToast('Ocurrió un error inesperado. Si algo no anda, cerrá y abrí la app.', 'error'));

init();
