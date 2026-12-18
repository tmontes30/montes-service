import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult,
  signOut, onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, addDoc, updateDoc, deleteDoc, getDoc, writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const OWNER_EMAIL = 'tmontes30@gmail.com';
const DEFAULT_SERVICES = [
  { id: 'general', name: 'Mantención general', price: 40000 },
  { id: 'horquilla', name: 'Mantención horquilla', price: 30000 },
  { id: 'shock', name: 'Mantención shock', price: 30000 },
  { id: 'frenos', name: 'Sangrado frenos (par)', price: 15000 },
];

window.__msStarted = true;
const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
let db;
try {
  db = initializeFirestore(fbApp, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (err) {
  console.warn('Sin caché offline:', err);
  db = initializeFirestore(fbApp, {});
}

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const clp = new Intl.NumberFormat('es-CL', { style: 'currency', currency: 'CLP', maximumFractionDigits: 0 });
const money = (n) => clp.format(Math.round(n || 0));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let services = [];
let jobs = [];
let filter = 'pending';
let unsubs = [];
let editingId = null;

/* ---------- utilidades de fecha ---------- */
function isoDate(d) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function todayIso() { return isoDate(new Date()); }
function tomorrowIso() { const d = new Date(); d.setDate(d.getDate() + 1); return isoDate(d); }
function daysUntil(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(y, m - 1, d);
  const now = new Date(); now.setHours(0, 0, 0, 0);
  return Math.round((target - now) / 86400000);
}
function prettyDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('es-CL', { weekday: 'short', day: 'numeric', month: 'short' });
}
function dueLabel(iso) {
  const n = daysUntil(iso);
  if (n === null) return { text: 'sin fecha', cls: '' };
  if (n < 0) return { text: `atrasada · era ${prettyDate(iso)}`, cls: 'due-late' };
  if (n === 0) return { text: 'para hoy', cls: 'due-today' };
  if (n === 1) return { text: 'para mañana', cls: '' };
  return { text: `para el ${prettyDate(iso)}`, cls: '' };
}
function shortStamp(ms) {
  return ms ? new Date(ms).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }) : '';
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 2200);
}

function waLink(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 9 && digits.startsWith('9')) digits = '56' + digits;
  if (digits.length === 8) digits = '569' + digits;
  return `https://wa.me/${digits}`;
}

/* ---------- auth ---------- */
$('#login-btn').addEventListener('click', async () => {
  $('#login-error').hidden = true;
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (err) {
    if (err.code === 'auth/popup-blocked' || err.code === 'auth/operation-not-supported-in-this-environment') {
      sessionStorage.setItem('ms-redirect', '1');
      await signInWithRedirect(auth, provider);
    } else if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') {
      showLoginError('No se pudo iniciar sesión: ' + (err.code || err.message));
    }
  }
});
if (sessionStorage.getItem('ms-redirect')) {
  sessionStorage.removeItem('ms-redirect');
  getRedirectResult(auth).catch((err) => showLoginError('No se pudo iniciar sesión: ' + (err.code || err.message)));
}

// Si Firebase no responde, no dejar la pantalla "Cargando…" para siempre.
let authResolved = false;
setTimeout(() => {
  if (authResolved) return;
  $('#loading').hidden = true;
  $('#login-view').hidden = false;
  showLoginError(navigator.onLine
    ? 'La conexión con Google está tardando. Prueba "Entrar con Google" o recarga la página.'
    : 'Sin conexión a internet.');
}, 8000);
$('#logout-btn').addEventListener('click', () => { if (confirm('¿Cerrar sesión?')) signOut(auth); });

function showLoginError(msg) {
  const e = $('#login-error'); e.textContent = msg; e.hidden = false;
}

onAuthStateChanged(auth, async (user) => {
  authResolved = true;
  unsubs.forEach((u) => u()); unsubs = [];
  $('#loading').hidden = true;
  $('#login-error').hidden = true;
  if (!user) {
    $('#app-view').hidden = true; $('#login-view').hidden = false;
    return;
  }
  if (user.email !== OWNER_EMAIL) {
    await signOut(auth);
    showLoginError(`La cuenta ${user.email} no tiene acceso.`);
    return;
  }
  $('#login-view').hidden = true; $('#app-view').hidden = false;
  await seedIfNeeded();
  unsubs.push(onSnapshot(collection(db, 'services'), (snap) => {
    services = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.name.localeCompare(b.name));
    renderServices();
    if ($('#job-dialog').open) renderPicks(currentPickState());
  }, onDataError));
  unsubs.push(onSnapshot(collection(db, 'jobs'), (snap) => {
    jobs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderJobs();
  }, onDataError));
});

function onDataError(err) {
  console.error(err);
  toast('Error leyendo datos: ' + (err.code || err.message));
}

async function seedIfNeeded() {
  try {
    const meta = doc(db, 'meta', 'app');
    const snap = await getDoc(meta);
    if (snap.exists()) return;
    const batch = writeBatch(db);
    DEFAULT_SERVICES.forEach((s, i) => batch.set(doc(db, 'services', s.id), { name: s.name, price: s.price, active: true, order: i }));
    batch.set(meta, { seeded: true, createdAt: Date.now() });
    await batch.commit();
  } catch (err) {
    console.warn('seed', err);
  }
}

/* ---------- tabs ---------- */
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
  $('#jobs-tab').hidden = t.dataset.tab !== 'jobs';
  $('#services-tab').hidden = t.dataset.tab !== 'services';
  window.scrollTo(0, 0);
}));

/* ---------- trabajos ---------- */
$$('.chip').forEach((c) => c.addEventListener('click', () => {
  filter = c.dataset.filter;
  $$('.chip').forEach((x) => x.classList.toggle('active', x === c));
  renderJobs();
}));
$('#search').addEventListener('input', renderJobs);

function renderJobs() {
  const unpaid = jobs.filter((j) => !j.paid);
  const owedDelivered = unpaid.filter((j) => j.delivered).reduce((s, j) => s + (j.total || 0), 0);
  const owedShop = unpaid.filter((j) => !j.delivered).reduce((s, j) => s + (j.total || 0), 0);
  $('#owed-total').textContent = money(owedDelivered + owedShop);
  $('#owed-delivered').textContent = money(owedDelivered);
  $('#owed-shop').textContent = money(owedShop);
  $('#c-pending').textContent = jobs.filter((j) => !j.delivered).length || '';
  $('#c-unpaid').textContent = jobs.filter((j) => j.delivered && !j.paid).length || '';

  const q = $('#search').value.trim().toLowerCase();
  let list = jobs.filter((j) => {
    if (filter === 'pending') return !j.delivered;
    if (filter === 'unpaid') return j.delivered && !j.paid;
    if (filter === 'paid') return j.paid;
    return true;
  });
  if (q) list = list.filter((j) => (j.client || '').toLowerCase().includes(q) || (j.bike || '').toLowerCase().includes(q));

  const byDue = (a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999');
  if (filter === 'pending') list.sort(byDue);
  else if (filter === 'unpaid') list.sort((a, b) => (a.deliveredAt || 0) - (b.deliveredAt || 0));
  else if (filter === 'paid') list.sort((a, b) => (b.paidAt || 0) - (a.paidAt || 0));
  else list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  $('#empty').hidden = list.length > 0;
  $('#job-list').innerHTML = list.map(jobHtml).join('');
}

function jobHtml(j) {
  const due = dueLabel(j.dueDate);
  const n = daysUntil(j.dueDate);
  const cls = ['job'];
  if (j.paid) cls.push('paid');
  else if (j.delivered) cls.push('delivered');
  else if (n !== null && n < 0) cls.push('late');
  else if (n === 0) cls.push('today');

  const items = (j.items || []).map((i) => esc(i.name)).join(' · ') || 'Sin servicios';
  const meta = [];
  if (!j.delivered) meta.push(`<span class="${due.cls}">${esc(due.text)}</span>`);
  else meta.push(`<span>entregada ${esc(shortStamp(j.deliveredAt))}</span>`);
  if (j.paid) meta.push(`<span>pagada ${esc(shortStamp(j.paidAt))}</span>`);
  if (j.bike) meta.push(`<span>🚲 ${esc(j.bike)}</span>`);
  const wa = waLink(j.phone);
  if (wa) meta.push(`<a class="wa" href="${wa}" target="_blank" rel="noopener">WhatsApp</a>`);
  if (j.notes) meta.push(`<span>📝 ${esc(j.notes)}</span>`);

  return `<li class="${cls.join(' ')}" data-id="${j.id}">
    <div class="job-head" data-edit>
      <span class="job-client">${esc(j.client)}</span>
      <span class="job-total">${money(j.total)}</span>
    </div>
    <p class="job-items" data-edit>${items}</p>
    <div class="job-meta">${meta.join('')}</div>
    <div class="job-actions">
      <button class="toggle t-delivered ${j.delivered ? 'on' : ''}" data-toggle="delivered">${j.delivered ? '✓ Entregada' : 'Entregar'}</button>
      <button class="toggle t-paid ${j.paid ? 'on' : ''}" data-toggle="paid">${j.paid ? '✓ Pagada' : 'Marcar pagada'}</button>
    </div>
  </li>`;
}

$('#job-list').addEventListener('click', async (e) => {
  const li = e.target.closest('.job');
  if (!li) return;
  const job = jobs.find((j) => j.id === li.dataset.id);
  if (!job) return;
  const tog = e.target.closest('[data-toggle]');
  if (tog) {
    const field = tog.dataset.toggle;
    const value = !job[field];
    const stamp = field === 'delivered' ? 'deliveredAt' : 'paidAt';
    try {
      await updateDoc(doc(db, 'jobs', job.id), { [field]: value, [stamp]: value ? Date.now() : null });
      if (field === 'paid' && value) toast(`${job.client}: pagado ${money(job.total)}`);
      if (field === 'delivered' && value) toast(`${job.client}: entregada`);
    } catch (err) { toast('Error: ' + (err.code || err.message)); }
    return;
  }
  if (e.target.closest('[data-edit]')) openJob(job);
});

/* ---------- formulario de trabajo ---------- */
const dlg = $('#job-dialog');
const form = $('#job-form');

$('#add-job').addEventListener('click', () => openJob(null));
$('#cancel-job').addEventListener('click', () => dlg.close());

function openJob(job) {
  editingId = job ? job.id : null;
  form.reset();
  $('#job-title').textContent = job ? 'Editar trabajo' : 'Nuevo trabajo';
  $('#delete-job').hidden = !job;
  form.client.value = job?.client || '';
  form.dueDate.value = job ? (job.dueDate || '') : tomorrowIso();
  form.phone.value = job?.phone || '';
  form.bike.value = job?.bike || '';
  form.notes.value = job?.notes || '';
  form.adjust.value = job?.adjust || '';
  $('#more').open = !!(job && (job.phone || job.bike || job.notes || job.adjust));

  // Estado de servicios: los del trabajo (con su precio guardado) + catálogo activo
  const state = new Map();
  (job?.items || []).forEach((it, i) => state.set(it.id || `x${i}`, { id: it.id || `x${i}`, name: it.name, price: it.price, checked: true }));
  renderPicks(state);
  dlg.showModal();
  if (!job) setTimeout(() => form.client.focus(), 50);
}

function currentPickState() {
  const state = new Map();
  $$('#service-picks input').forEach((inp) => {
    state.set(inp.value, { id: inp.value, name: inp.dataset.name, price: Number(inp.dataset.price), checked: inp.checked });
  });
  return state;
}

function renderPicks(state) {
  const picks = [];
  services.filter((s) => s.active !== false).forEach((s) => {
    const prev = state.get(s.id);
    picks.push(prev ? { ...prev } : { id: s.id, name: s.name, price: s.price, checked: false });
    state.delete(s.id);
  });
  // Servicios del trabajo que ya no están en el catálogo activo
  state.forEach((p) => { if (p.checked) picks.push(p); });

  $('#service-picks').innerHTML = picks.map((p) => `
    <label class="pick">
      <input type="checkbox" value="${esc(p.id)}" data-name="${esc(p.name)}" data-price="${p.price}" ${p.checked ? 'checked' : ''}>
      <span class="p-name">${esc(p.name)}</span>
      <span class="p-price">${money(p.price)}</span>
    </label>`).join('') || '<p class="empty">Agrega servicios en la pestaña Servicios.</p>';
  updateTotal();
}

function selectedItems() {
  return $$('#service-picks input:checked').map((inp) => ({ id: inp.value, name: inp.dataset.name, price: Number(inp.dataset.price) }));
}
function updateTotal() {
  const t = selectedItems().reduce((s, i) => s + i.price, 0) + (Number(form.adjust.value) || 0);
  $('#job-total').textContent = money(t);
  return t;
}
$('#service-picks').addEventListener('change', updateTotal);
form.adjust.addEventListener('input', updateTotal);

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const client = form.client.value.trim();
  if (!client) { form.client.focus(); return; }
  const items = selectedItems();
  if (!items.length && !confirm('No marcaste ningún servicio. ¿Guardar igual?')) return;
  const data = {
    client,
    items,
    adjust: Number(form.adjust.value) || 0,
    total: updateTotal(),
    dueDate: form.dueDate.value || '',
    phone: form.phone.value.trim(),
    bike: form.bike.value.trim(),
    notes: form.notes.value.trim(),
  };
  dlg.close();
  try {
    if (editingId) {
      await updateDoc(doc(db, 'jobs', editingId), data);
      toast('Trabajo actualizado');
    } else {
      await addDoc(collection(db, 'jobs'), { ...data, delivered: false, paid: false, deliveredAt: null, paidAt: null, createdAt: Date.now() });
      toast(`Agregado: ${client}`);
    }
  } catch (err) { toast('Error al guardar: ' + (err.code || err.message)); }
});

$('#delete-job').addEventListener('click', async () => {
  if (!editingId) return;
  const job = jobs.find((j) => j.id === editingId);
  if (!confirm(`¿Eliminar el trabajo de ${job?.client || 'este cliente'}?`)) return;
  dlg.close();
  try { await deleteDoc(doc(db, 'jobs', editingId)); toast('Trabajo eliminado'); }
  catch (err) { toast('Error: ' + (err.code || err.message)); }
});

/* ---------- servicios ---------- */
function renderServices() {
  $('#service-list').innerHTML = services.map((s) => `
    <li class="service ${s.active === false ? 'inactive' : ''}" data-id="${s.id}">
      <input data-field="name" value="${esc(s.name)}" aria-label="Nombre">
      <input data-field="price" type="number" inputmode="numeric" min="0" step="500" value="${s.price}" aria-label="Precio">
      <div class="row-actions">
        <button data-act="toggle" title="${s.active === false ? 'Activar' : 'Ocultar'}">${s.active === false ? '🙈' : '👁'}</button>
        <button data-act="delete" title="Eliminar">🗑</button>
      </div>
    </li>`).join('') || '<p class="empty">Sin servicios todavía.</p>';
}

$('#service-list').addEventListener('change', async (e) => {
  const inp = e.target.closest('input[data-field]');
  if (!inp) return;
  const id = inp.closest('.service').dataset.id;
  const field = inp.dataset.field;
  const value = field === 'price' ? Math.max(0, Number(inp.value) || 0) : inp.value.trim();
  if (field === 'name' && !value) { renderServices(); return; }
  try { await updateDoc(doc(db, 'services', id), { [field]: value }); toast('Servicio guardado'); }
  catch (err) { toast('Error: ' + (err.code || err.message)); }
});

$('#service-list').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const id = btn.closest('.service').dataset.id;
  const s = services.find((x) => x.id === id);
  try {
    if (btn.dataset.act === 'toggle') {
      await updateDoc(doc(db, 'services', id), { active: s.active === false });
      toast(s.active === false ? 'Servicio activado' : 'Servicio oculto (no aparece al crear trabajos)');
    } else if (confirm(`¿Eliminar "${s.name}"? Los trabajos antiguos no cambian.`)) {
      await deleteDoc(doc(db, 'services', id));
    }
  } catch (err) { toast('Error: ' + (err.code || err.message)); }
});

$('#service-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const name = f.elements.name.value.trim();
  const price = Math.max(0, Number(f.elements.price.value) || 0);
  if (!name) return;
  try {
    const order = services.reduce((m, s) => Math.max(m, s.order ?? 0), -1) + 1;
    await addDoc(collection(db, 'services'), { name, price, active: true, order });
    f.reset();
    toast('Servicio agregado');
  } catch (err) { toast('Error: ' + (err.code || err.message)); }
});
