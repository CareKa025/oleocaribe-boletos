/* ═══════════════════════════════════════════════════════════
   OLEOCARIBE — Boletos de Cosecha
   app.js  —  Vanilla JS, sin dependencias de servidor
═══════════════════════════════════════════════════════════ */

'use strict';

/* ──────────────────────────────────────────────
   CRC32
────────────────────────────────────────────── */
const CRC32 = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c;
  }
  return {
    compute(str) {
      let crc = 0xFFFFFFFF;
      for (let i = 0; i < str.length; i++)
        crc = table[(crc ^ str.charCodeAt(i)) & 0xFF] ^ (crc >>> 8);
      return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).toUpperCase().padStart(8, '0');
    }
  };
})();

/* ──────────────────────────────────────────────
   IndexedDB
────────────────────────────────────────────── */
const DB_NAME    = 'oleocaribe_v1';
const DB_VERSION = 1;
const STORE      = 'reportes';
let db = null;

function initDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => { db = req.result; resolve(); };
    req.onupgradeneeded = (e) => {
      const d = e.target.result;
      if (!d.objectStoreNames.contains(STORE)) {
        const s = d.createObjectStore(STORE, { keyPath: 'boletoId' });
        s.createIndex('fecha',     'fecha',     { unique: false });
        s.createIndex('placa',     'placa',     { unique: false });
        s.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
  });
}

function dbSave(report) {
  return new Promise((resolve, reject) => {
    const tx  = db.transaction([STORE], 'readwrite');
    const req = tx.objectStore(STORE).put(report);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

function dbGetAll() {
  return new Promise((resolve, reject) => {
    const tx  = db.transaction([STORE], 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror   = () => reject(req.error);
  });
}

function dbGet(boletoId) {
  return new Promise((resolve, reject) => {
    const tx  = db.transaction([STORE], 'readonly');
    const req = tx.objectStore(STORE).get(boletoId);
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

/* ──────────────────────────────────────────────
   Boleto ID  —  AAAAMMDD-XXX
────────────────────────────────────────────── */
function todayStr() {
  const n = new Date();
  const y = n.getFullYear();
  const m = String(n.getMonth() + 1).padStart(2, '0');
  const d = String(n.getDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

// Fecha local en formato YYYY-MM-DD (para el campo <input type="date">)
function localDateStr() {
  const n = new Date();
  const y = n.getFullYear();
  const m = String(n.getMonth() + 1).padStart(2, '0');
  const d = String(n.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function peekNextId() {
  const today = todayStr();
  const saved = localStorage.getItem('boleto_last_date');
  const seq   = (saved !== today) ? 1
    : parseInt(localStorage.getItem(`boleto_seq_${today}`) || '0', 10) + 1;
  return `${today}-${String(seq).padStart(3, '0')}`;
}

function commitNextId() {
  const today = todayStr();
  const key   = `boleto_seq_${today}`;
  if (localStorage.getItem('boleto_last_date') !== today) {
    localStorage.setItem('boleto_last_date', today);
    localStorage.setItem(key, '0');
  }
  const seq = parseInt(localStorage.getItem(key) || '0', 10) + 1;
  localStorage.setItem(key, String(seq));
  return `${today}-${String(seq).padStart(3, '0')}`;
}

/* ──────────────────────────────────────────────
   Payload
────────────────────────────────────────────── */
function buildPayload(data) {
  const [y, mo, d] = data.fecha.split('-');
  const fCompact   = `${d}${mo}${y.slice(2)}`; // DDMMYY

  const parts = [
    `B:${data.boletoId}`,
    `P:${data.placa}`,
    `F:${fCompact}`,
    `S:${data.supervisor}`,
  ];

  if (data.racimos.length)
    parts.push('LR:' + data.racimos.map(r => `${r.lote}=${r.cantidad}`).join(','));

  if (data.sacos.length)
    parts.push('LS:' + data.sacos.map(s => `${s.lote}=${s.cantidad}`).join(','));

  const base = parts.join('|');
  const crc  = CRC32.compute(base).slice(0, 4); // 4 hex chars
  return `${base}|CRC=${crc}`;
}

/* ──────────────────────────────────────────────
   QR helpers
────────────────────────────────────────────── */
function renderQR(canvasId, payload, size) {
  return new Promise((resolve, reject) => {
    const canvas = document.getElementById(canvasId);
    QRCode.toCanvas(canvas, payload, {
      width: size,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' },
    }, (err) => err ? reject(err) : resolve(canvas));
  });
}

function canvasToDataURL(canvasId) {
  return document.getElementById(canvasId).toDataURL('image/png');
}

/* ──────────────────────────────────────────────
   Form state
────────────────────────────────────────────── */
let currentReport = null; // reporte activo en pantalla QR
let detailReport  = null; // reporte activo en modal detalle
let allReports    = [];   // cache historial

/* ──────────────────────────────────────────────
   Init form
────────────────────────────────────────────── */
function initForm(keepPlacaAndSupervisor = false) {
  // Boleto ID preview (sin comprometer la secuencia todavía)
  document.getElementById('boleto-id').value = peekNextId();

  // Fecha por defecto: hoy (hora local, no UTC)
  if (!keepPlacaAndSupervisor) {
    document.getElementById('placa').value      = '';
    document.getElementById('supervisor').value = localStorage.getItem('last_supervisor') || '';
  }
  document.getElementById('fecha').value = localDateStr();

  // Limpiar tablas
  ['racimos', 'sacos'].forEach(t => {
    document.getElementById(`tbody-${t}`).innerHTML = '';
    syncTableUI(t);
  });

  hideErrors();
}

/* ──────────────────────────────────────────────
   Tabla dinámica
────────────────────────────────────────────── */
function addRow(type, lote = '', cantidad = '', silent = false) {
  const tbody     = document.getElementById(`tbody-${type}`);
  const isSacos   = type === 'sacos';
  const lotePH    = isSacos ? 'Ej: 3605' : 'Ej: 3508';
  const cantPH    = isSacos ? 'Ej: 16'   : 'Ej: 820';
  const focusCls  = isSacos ? 'sacos'    : '';

  const tr = document.createElement('tr');
  tr.className = 'border-b border-slate-100';
  tr.innerHTML = `
    <td class="py-1.5 px-1">
      <input type="text" placeholder="${lotePH}" value="${escHtml(lote)}"
        class="table-input ${focusCls}" data-type="${type}" data-field="lote">
    </td>
    <td class="py-1.5 px-1">
      <input type="number" placeholder="${cantPH}" value="${escHtml(cantidad)}" min="0"
        class="table-input ${focusCls}" data-type="${type}" data-field="cantidad">
    </td>
    <td class="py-1.5 px-1 text-right">
      <button type="button" onclick="removeRow(this)" class="btn-delete-row" title="Eliminar fila">✕</button>
    </td>`;
  tbody.appendChild(tr);
  syncTableUI(type);
  if (!silent) tr.querySelector('input').focus();
}

function removeRow(btn) {
  const tr   = btn.closest('tr');
  const type = tr.querySelector('[data-type]').dataset.type;
  tr.remove();
  syncTableUI(type);
}

function syncTableUI(type) {
  const tbody = document.getElementById(`tbody-${type}`);
  const has   = tbody.children.length > 0;
  document.getElementById(`wrap-${type}`).classList.toggle('hidden', !has);
  document.getElementById(`empty-${type}`).classList.toggle('hidden', has);
}

function getTableData(type) {
  return [...document.getElementById(`tbody-${type}`).querySelectorAll('tr')].map(tr => ({
    lote:     tr.querySelector('[data-field="lote"]').value.trim(),
    cantidad: tr.querySelector('[data-field="cantidad"]').value.trim(),
  }));
}

/* ──────────────────────────────────────────────
   Validación
────────────────────────────────────────────── */
function validate() {
  const errors = [];
  const placa      = document.getElementById('placa').value.trim();
  const fecha      = document.getElementById('fecha').value.trim();
  const supervisor = document.getElementById('supervisor').value.trim();

  if (!placa)      errors.push('La placa del camión es obligatoria.');
  if (!fecha)      errors.push('La fecha es obligatoria.');
  if (!supervisor) errors.push('El ID del supervisor es obligatorio.');

  const racimos = getTableData('racimos');
  const sacos   = getTableData('sacos');

  const hasR = racimos.some(r => r.lote || r.cantidad);
  const hasS = sacos.some(s => s.lote || s.cantidad);

  if (!hasR && !hasS)
    errors.push('Debe registrar al menos un lote de racimos o un lote de sacos.');

  racimos.forEach((r, i) => {
    if (!r.lote)     errors.push(`Racimos fila ${i+1}: el lote no puede estar vacío.`);
    if (!r.cantidad) errors.push(`Racimos fila ${i+1}: la cantidad no puede estar vacía.`);
    else if (isNaN(+r.cantidad) || +r.cantidad < 0)
      errors.push(`Racimos fila ${i+1}: la cantidad debe ser un número válido.`);
  });

  sacos.forEach((s, i) => {
    if (!s.lote)     errors.push(`Sacos fila ${i+1}: el lote no puede estar vacío.`);
    if (!s.cantidad) errors.push(`Sacos fila ${i+1}: la cantidad no puede estar vacía.`);
    else if (isNaN(+s.cantidad) || +s.cantidad < 0)
      errors.push(`Sacos fila ${i+1}: la cantidad debe ser un número válido.`);
  });

  return errors;
}

function showErrors(errors) {
  const box = document.getElementById('form-errors');
  box.innerHTML = errors.map(e => `<p>${e}</p>`).join('');
  box.classList.remove('hidden');
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function hideErrors() {
  document.getElementById('form-errors').classList.add('hidden');
}

/* ──────────────────────────────────────────────
   Generar QR
────────────────────────────────────────────── */
async function generateQR() {
  hideErrors();
  const errors = validate();
  if (errors.length) { showErrors(errors); return; }

  const placa      = document.getElementById('placa').value.trim().toUpperCase();
  const fecha      = document.getElementById('fecha').value.trim();
  const supervisor = document.getElementById('supervisor').value.trim();
  const racimos    = getTableData('racimos').filter(r => r.lote && r.cantidad);
  const sacos      = getTableData('sacos').filter(s => s.lote && s.cantidad);

  // Guardar supervisor para próximo uso
  localStorage.setItem('last_supervisor', supervisor);

  // Comprometer el ID ahora que el formulario es válido
  const boletoId = commitNextId();
  document.getElementById('boleto-id').value = boletoId;

  const data = { boletoId, placa, fecha, supervisor, racimos, sacos };
  const payload = buildPayload(data);

  const report = { ...data, payload, createdAt: new Date().toISOString() };

  try {
    await dbSave(report);
  } catch (err) {
    console.error(err);
    toast('Error al guardar el reporte. Intente nuevamente.');
    return;
  }

  currentReport = report;
  await showQRSection(report);
}

async function showQRSection(report) {
  const [y, mo, d] = report.fecha.split('-');

  document.getElementById('qr-boleto-id').textContent = report.boletoId;
  document.getElementById('qr-placa').textContent     = report.placa;
  document.getElementById('qr-meta').textContent      =
    `${d}/${mo}/${y}  ·  Supervisor: ${report.supervisor}`;
  document.getElementById('qr-payload').textContent   = report.payload;

  await renderQR('qr-canvas', report.payload, 280);

  document.getElementById('section-form').classList.add('hidden');
  document.getElementById('section-qr').classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function startNewReport() {
  document.getElementById('section-qr').classList.add('hidden');
  document.getElementById('section-form').classList.remove('hidden');
  currentReport = null;

  // Actualizar el preview del próximo ID
  document.getElementById('boleto-id').value = peekNextId();

  // Limpiar tablas pero conservar placa y supervisor
  ['racimos', 'sacos'].forEach(t => {
    document.getElementById(`tbody-${t}`).innerHTML = '';
    syncTableUI(t);
  });
  document.getElementById('fecha').value = localDateStr();
  hideErrors();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ──────────────────────────────────────────────
   Acciones QR
────────────────────────────────────────────── */
function downloadQR(canvasId = 'qr-canvas', report = null) {
  const r    = report || currentReport;
  const link = document.createElement('a');
  link.download = `boleto-${r ? r.boletoId : 'qr'}.png`;
  link.href = document.getElementById(canvasId).toDataURL('image/png');
  link.click();
  toast('QR descargado como PNG');
}

function copyPayload(report = null) {
  const payload = (report || currentReport)?.payload;
  if (!payload) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(payload).then(() => toast('Payload copiado al portapapeles'));
  } else {
    const el = document.createElement('textarea');
    el.value = payload;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    el.remove();
    toast('Payload copiado al portapapeles');
  }
}

function printCurrentQR(report = null) {
  const r = report || currentReport;
  if (!r) return;

  // Generar QR en canvas temporal para la impresión
  const tmp = document.createElement('canvas');
  QRCode.toCanvas(tmp, r.payload, { width: 300, margin: 2, errorCorrectionLevel: 'M' }, () => {
    const imgSrc = tmp.toDataURL('image/png');
    const [y, mo, d] = r.fecha.split('-');

    const racimoRows = (r.racimos || [])
      .map(x => `<tr><td>${x.lote}</td><td style="text-align:right">${x.cantidad}</td></tr>`)
      .join('');
    const sacoRows = (r.sacos || [])
      .map(x => `<tr><td>${x.lote}</td><td style="text-align:right">${x.cantidad}</td></tr>`)
      .join('');

    const racimoTotal = (r.racimos || []).reduce((s, x) => s + Number(x.cantidad), 0);
    const sacoTotal   = (r.sacos   || []).reduce((s, x) => s + Number(x.cantidad), 0);

    const win = window.open('', '_blank', 'width=420,height=700');
    win.document.write(`<!DOCTYPE html><html><head>
      <meta charset="UTF-8">
      <title>Boleto ${r.boletoId}</title>
      <style>
        body { font-family: monospace; text-align:center; padding:16px; font-size:13px; }
        h1 { font-size:16px; margin:6px 0; }
        h2 { font-size:13px; color:#555; margin:4px 0 12px; }
        img { width:260px; height:260px; border:3px solid #166534; border-radius:10px; }
        table { width:100%; border-collapse:collapse; margin:8px 0; font-size:12px; }
        th { background:#f0fdf4; color:#166534; text-align:left; padding:4px 6px; }
        td { padding:3px 6px; border-bottom:1px solid #eee; }
        .section-title { font-weight:bold; text-align:left; margin:10px 0 2px; }
        .payload { font-size:9px; word-break:break-all; border:1px solid #ccc; padding:6px;
                   border-radius:6px; text-align:left; margin-top:10px; color:#333; }
        .meta { color:#666; font-size:11px; }
        @media print { body { padding:0; } }
      </style></head><body>
      <img src="${imgSrc}" alt="QR">
      <h1>${r.boletoId}</h1>
      <h2>${r.placa}</h2>
      <p class="meta">${d}/${mo}/${y} &nbsp;·&nbsp; Supervisor: ${r.supervisor}</p>
      ${racimoRows ? `<p class="section-title">🌿 Lotes de Racimos (Total: ${racimoTotal})</p>
        <table><tr><th>Lote</th><th style="text-align:right">Racimos</th></tr>${racimoRows}</table>` : ''}
      ${sacoRows ? `<p class="section-title">🛍️ Lotes de Sacos (Total: ${sacoTotal})</p>
        <table><tr><th>Lote</th><th style="text-align:right">Sacos</th></tr>${sacoRows}</table>` : ''}
      <div class="payload">${r.payload}</div>
      <script>window.onload=()=>{window.print();setTimeout(()=>window.close(),800);}<\/script>
    </body></html>`);
    win.document.close();
  });
}

/* ──────────────────────────────────────────────
   Pantalla completa QR
────────────────────────────────────────────── */
async function showFullscreenQR(report = null) {
  const r = report || currentReport;
  if (!r) return;

  const [y, mo, d] = r.fecha.split('-');
  document.getElementById('fs-boleto-id').textContent  = r.boletoId;
  document.getElementById('fs-placa').textContent      = r.placa;
  document.getElementById('fs-fecha').textContent      = `${d}/${mo}/${y}`;
  document.getElementById('fs-supervisor').textContent = `Supervisor: ${r.supervisor}`;

  const size = Math.min(window.innerWidth, window.innerHeight) - 180;
  await renderQR('qr-fullscreen', r.payload, Math.max(size, 200));

  document.getElementById('modal-fullscreen').classList.remove('hidden');
  if (document.documentElement.requestFullscreen)
    document.documentElement.requestFullscreen().catch(() => {});
}

function closeFullscreen() {
  document.getElementById('modal-fullscreen').classList.add('hidden');
  if (document.exitFullscreen && document.fullscreenElement)
    document.exitFullscreen().catch(() => {});
}

/* ──────────────────────────────────────────────
   Historial
────────────────────────────────────────────── */
async function refreshHistory() {
  try {
    allReports = await dbGetAll();
    filterHistory();
  } catch (err) {
    console.error(err);
    toast('Error al cargar el historial.');
  }
}

function filterHistory() {
  const text = document.getElementById('search-text').value.trim().toLowerCase();
  const date = document.getElementById('search-date').value;
  const sort = document.getElementById('sort-order').value;

  let list = [...allReports];

  if (text)
    list = list.filter(r =>
      r.boletoId.toLowerCase().includes(text) ||
      r.placa.toLowerCase().includes(text));

  if (date)
    list = list.filter(r => r.fecha === date);

  list.sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    return sort === 'desc' ? tb - ta : ta - tb;
  });

  renderHistory(list);
}

function renderHistory(list) {
  const container = document.getElementById('history-list');
  const empty     = document.getElementById('history-empty');
  const countEl   = document.getElementById('history-count');

  countEl.textContent = `${list.length} reporte${list.length !== 1 ? 's' : ''}`;

  if (list.length === 0) {
    container.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  container.innerHTML = list.map(r => {
    const [y, mo, d]   = r.fecha.split('-');
    const fechaFmt     = `${d}/${mo}/${y}`;
    const totalRacimos = (r.racimos || []).reduce((s, x) => s + Number(x.cantidad), 0);
    const totalSacos   = (r.sacos   || []).reduce((s, x) => s + Number(x.cantidad), 0);
    const tags = [
      totalRacimos ? `🌿 ${totalRacimos} racimos` : '',
      totalSacos   ? `🛍️ ${totalSacos} sacos`    : '',
    ].filter(Boolean).join('  ·  ');

    return `
    <div class="history-card" onclick="openDetail('${escAttr(r.boletoId)}')">
      <div class="flex justify-between items-start gap-2">
        <div class="min-w-0">
          <p class="font-mono font-extrabold text-green-700 text-sm truncate">${r.boletoId}</p>
          <p class="font-extrabold text-slate-900 text-xl tracking-widest truncate">${r.placa}</p>
          <p class="text-xs text-slate-500 mt-0.5">${fechaFmt}  ·  Sup: ${r.supervisor}</p>
          <p class="text-xs text-slate-400 mt-0.5">${tags}</p>
        </div>
        <span class="text-slate-300 text-2xl flex-shrink-0 mt-1">›</span>
      </div>
      <div class="flex gap-2 mt-3">
        <button onclick="event.stopPropagation(); openDetail('${escAttr(r.boletoId)}')"
          class="flex-1 text-xs bg-green-50 text-green-800 font-bold py-2.5 rounded-xl active:bg-green-100">
          Ver QR
        </button>
        <button onclick="event.stopPropagation(); duplicateReport('${escAttr(r.boletoId)}')"
          class="flex-1 text-xs bg-yellow-50 text-yellow-800 font-bold py-2.5 rounded-xl active:bg-yellow-100">
          Duplicar
        </button>
      </div>
    </div>`;
  }).join('');
}

function clearSearch() {
  document.getElementById('search-text').value = '';
  document.getElementById('search-date').value = '';
  filterHistory();
}

/* ──────────────────────────────────────────────
   Modal Detalle
────────────────────────────────────────────── */
async function openDetail(boletoId) {
  const r = await dbGet(boletoId);
  if (!r) return;
  detailReport = r;

  const [y, mo, d] = r.fecha.split('-');
  const fechaFmt   = `${d}/${mo}/${y}`;

  document.getElementById('det-boleto-id').textContent = r.boletoId;
  document.getElementById('det-placa').textContent     = r.placa;
  document.getElementById('det-payload').textContent   = r.payload;

  await renderQR('qr-detail', r.payload, 220);

  // Datos
  const racimoTotal = (r.racimos || []).reduce((s, x) => s + Number(x.cantidad), 0);
  const sacoTotal   = (r.sacos   || []).reduce((s, x) => s + Number(x.cantidad), 0);

  let html = `
    <div class="grid grid-cols-2 gap-2">
      <div class="bg-slate-50 rounded-xl p-3">
        <p class="text-xs text-slate-400 font-bold uppercase">Fecha</p>
        <p class="font-bold text-slate-800">${fechaFmt}</p>
      </div>
      <div class="bg-slate-50 rounded-xl p-3">
        <p class="text-xs text-slate-400 font-bold uppercase">Supervisor</p>
        <p class="font-bold text-slate-800">${r.supervisor}</p>
      </div>
    </div>`;

  if (r.racimos?.length) {
    html += `
    <div class="bg-green-50 rounded-xl p-3">
      <p class="font-bold text-green-800 text-sm mb-2">🌿 Racimos — Total: ${racimoTotal}</p>
      <table class="w-full text-xs">
        <tr class="text-green-600 font-bold"><td>Lote</td><td class="text-right">Racimos</td></tr>
        ${r.racimos.map(x => `<tr class="border-t border-green-100">
          <td class="py-0.5">${x.lote}</td>
          <td class="text-right font-mono">${x.cantidad}</td></tr>`).join('')}
      </table>
    </div>`;
  }

  if (r.sacos?.length) {
    html += `
    <div class="bg-yellow-50 rounded-xl p-3">
      <p class="font-bold text-yellow-800 text-sm mb-2">🛍️ Sacos — Total: ${sacoTotal}</p>
      <table class="w-full text-xs">
        <tr class="text-yellow-600 font-bold"><td>Lote</td><td class="text-right">Sacos</td></tr>
        ${r.sacos.map(x => `<tr class="border-t border-yellow-100">
          <td class="py-0.5">${x.lote}</td>
          <td class="text-right font-mono">${x.cantidad}</td></tr>`).join('')}
      </table>
    </div>`;
  }

  document.getElementById('det-content').innerHTML = html;

  // Botones del modal
  document.getElementById('det-btn-duplicate').onclick = () => {
    closeDetail();
    duplicateReport(boletoId);
  };
  document.getElementById('det-btn-download').onclick = () => {
    const link = document.createElement('a');
    link.download = `boleto-${r.boletoId}.png`;
    link.href = document.getElementById('qr-detail').toDataURL('image/png');
    link.click();
    toast('QR descargado');
  };
  document.getElementById('det-btn-print').onclick      = () => printCurrentQR(r);
  document.getElementById('det-btn-fullscreen').onclick = () => { closeDetail(); showFullscreenQR(r); };

  document.getElementById('modal-detail').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
}

function closeDetail() {
  document.getElementById('modal-detail').classList.add('hidden');
  document.body.style.overflow = '';
  detailReport = null;
}

/* ──────────────────────────────────────────────
   Duplicar reporte
────────────────────────────────────────────── */
async function duplicateReport(boletoId) {
  const r = await dbGet(boletoId);
  if (!r) return;

  showTab('nuevo');

  // Actualizar preview ID (sin comprometer)
  document.getElementById('boleto-id').value = peekNextId();

  // Llenar campos
  document.getElementById('placa').value      = r.placa;
  document.getElementById('supervisor').value = r.supervisor;
  document.getElementById('fecha').value      = localDateStr();

  // Llenar tablas
  ['racimos', 'sacos'].forEach(type => {
    document.getElementById(`tbody-${type}`).innerHTML = '';
    (r[type] || []).forEach(row => addRow(type, row.lote, row.cantidad, true));
    syncTableUI(type);
  });

  document.getElementById('section-form').classList.remove('hidden');
  document.getElementById('section-qr').classList.add('hidden');
  hideErrors();

  toast(`Datos copiados del boleto ${boletoId}. Nuevo ID: ${peekNextId()}`);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ──────────────────────────────────────────────
   Tabs
────────────────────────────────────────────── */
function showTab(tab) {
  ['nuevo', 'historial'].forEach(t => {
    document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== tab);
    document.getElementById(`tab-btn-${t}`).classList.toggle('active', t === tab);
  });
  if (tab === 'historial') refreshHistory();
}

/* ──────────────────────────────────────────────
   Toast
────────────────────────────────────────────── */
let _toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

/* ──────────────────────────────────────────────
   PWA Install
────────────────────────────────────────────── */
let _installPrompt = null;

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  _installPrompt = e;
  document.getElementById('btn-install').classList.remove('hidden');
});

document.getElementById('btn-install').addEventListener('click', async () => {
  if (!_installPrompt) return;
  _installPrompt.prompt();
  const { outcome } = await _installPrompt.userChoice;
  if (outcome === 'accepted') document.getElementById('btn-install').classList.add('hidden');
  _installPrompt = null;
});

window.addEventListener('appinstalled', () => {
  document.getElementById('btn-install').classList.add('hidden');
  toast('¡Aplicación instalada exitosamente!');
});

/* ──────────────────────────────────────────────
   Service Worker
────────────────────────────────────────────── */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () =>
    navigator.serviceWorker.register('./service-worker.js')
      .then(r => console.log('[SW] registrado:', r.scope))
      .catch(e => console.warn('[SW] error:', e))
  );
}

/* ──────────────────────────────────────────────
   Utilidades
────────────────────────────────────────────── */
function escHtml(s)  { return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
function escAttr(s)  { return String(s).replace(/'/g, "\\'"); }

/* ──────────────────────────────────────────────
   Bootstrap
────────────────────────────────────────────── */
async function boot() {
  try {
    await initDB();
    initForm();
  } catch (err) {
    console.error('[boot]', err);
    toast('Error al inicializar. Refresque la página.');
  }
}

document.addEventListener('DOMContentLoaded', boot);
