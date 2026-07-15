// DR Property Manager — frontend
const $ = (sel, root = document) => root.querySelector(sel);
const $all = (sel, root = document) => [...root.querySelectorAll(sel)];

let TOKEN = localStorage.getItem('token') || null;
let ME = null;
let DASHBOARD = null;
let currentView = 'dashboard';
const DATA = { properties: [], guests: [], bookings: [], transactions: [], cleaningTasks: [], users: [], payouts: [], messages: [], leads: [] };

const WRITE_ROLES = {
  properties: ['admin', 'manager'],
  guests: ['admin', 'manager'],
  bookings: ['admin', 'manager'],
  transactions: ['admin', 'manager'],
  cleaningTasks: ['admin', 'manager', 'cleaner'],
  payouts: ['admin', 'manager'],
  messages: ['admin', 'manager'],
};
function canWrite(resource) {
  return !!ME && WRITE_ROLES[resource].includes(ME.role);
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (TOKEN) headers['Authorization'] = `Bearer ${TOKEN}`;
  const res = await fetch(`/api${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new Error((data && data.error) || res.statusText);
  return data;
}

function money(amount) {
  return `$${Number(amount).toFixed(2)}`;
}
function propertyName(id) {
  const p = DATA.properties.find((x) => x.id === id);
  return p ? p.name : '—';
}
function guestName(id) {
  const g = DATA.guests.find((x) => x.id === id);
  return g ? g.name : '—';
}
function propertyOptions(selectedId) {
  return DATA.properties
    .map((p) => `<option value="${p.id}" ${p.id === selectedId ? 'selected' : ''}>${p.name}</option>`)
    .join('');
}
function ownerOptions(selectedId) {
  return DATA.users
    .filter((u) => u.role === 'owner')
    .map((u) => `<option value="${u.id}" ${u.id === selectedId ? 'selected' : ''}>${u.name}</option>`)
    .join('');
}
function guestOptions(selectedId) {
  return DATA.guests
    .map((g) => `<option value="${g.id}" ${g.id === selectedId ? 'selected' : ''}>${g.name}</option>`)
    .join('');
}

// ---------------- auth ----------------
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = $('#login-username').value.trim();
  const password = $('#login-password').value;
  $('#login-error').textContent = '';
  try {
    const result = await api('/login', { method: 'POST', body: { username, password } });
    TOKEN = result.token;
    localStorage.setItem('token', TOKEN);
    await boot();
  } catch (err) {
    $('#login-error').textContent = err.message;
  }
});

$('#logout-btn').addEventListener('click', async () => {
  try { await api('/logout', { method: 'POST' }); } catch { /* ignore */ }
  logout();
});

function logout() {
  TOKEN = null;
  ME = null;
  localStorage.removeItem('token');
  $('#app-view').classList.add('hidden');
  $('#login-view').classList.remove('hidden');
  $('#login-password').value = '';
}

async function boot() {
  ME = await api('/me');
  $('#login-view').classList.add('hidden');
  $('#app-view').classList.remove('hidden');
  $('#user-name').textContent = ME.name;
  $('#user-role').textContent = ME.role;
  const canSeeProspects = ME.role === 'admin' || ME.role === 'manager';
  $(`[data-view="prospects"]`)?.classList.toggle('hidden', !canSeeProspects);
  await loadAllData();
  navigate(currentView);
}

async function loadAllData() {
  const [dashboard, properties, guests, bookings, transactions, cleaningTasks, payouts, messages] = await Promise.all([
    api('/dashboard'),
    api('/properties'),
    api('/guests'),
    api('/bookings'),
    api('/transactions'),
    api('/cleaningTasks'),
    api('/payouts'),
    api('/messages'),
  ]);
  DASHBOARD = dashboard;
  DATA.properties = properties;
  DATA.guests = guests;
  DATA.bookings = bookings;
  DATA.transactions = transactions;
  DATA.cleaningTasks = cleaningTasks;
  DATA.payouts = payouts;
  DATA.messages = messages;
  DATA.users = ME.role === 'admin' || ME.role === 'manager' ? await api('/users') : [];
}

// ---------------- nav ----------------
$all('.nav-link').forEach((link) => {
  link.addEventListener('click', (e) => {
    e.preventDefault();
    navigate(link.dataset.view);
  });
});

const RENDERERS = {
  dashboard: renderDashboard,
  prospects: renderProspects,
  properties: renderProperties,
  guests: renderGuests,
  bookings: renderBookings,
  finance: renderFinance,
  payouts: renderPayouts,
  messages: renderMessages,
  cleaning: renderCleaning,
};

function navigate(view) {
  currentView = view;
  $all('.nav-link').forEach((l) => l.classList.toggle('active', l.dataset.view === view));
  (RENDERERS[view] || renderDashboard)();
}

// ---------------- dashboard ----------------
function renderDashboard() {
  const rows = DASHBOARD.upcomingCheckIns
    .map(
      (b) => `
    <tr>
      <td>${propertyName(b.propertyId)}</td>
      <td>${guestName(b.guestId)}</td>
      <td>${b.checkIn}</td>
      <td>${b.checkOut}</td>
      <td><span class="status-pill status-${b.status}">${b.status}</span></td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="5">No upcoming check-ins</td></tr>`;

  const isOwner = ME.role === 'owner';
  const summaryRows = DASHBOARD.propertySummary
    .map(
      (p) => `
    <tr>
      <td>${p.name}</td>
      <td class="amount-income">${money(p.income)}</td>
      <td class="amount-expense">${money(p.expenses)}</td>
      <td>${p.commissionPercent}%</td>
      <td>${money(p.managementFee)}</td>
      <td>${money(p.ownerPayout)}</td>
      <td>${money(p.paidOut)}</td>
      <td class="${p.balanceDue > 0 ? 'amount-expense' : ''}">${money(p.balanceDue)}</td>
      ${!isOwner ? `<td class="actions"><button class="btn secondary small" data-statement="${p.id}">Draft Statement</button></td>` : ''}
    </tr>`
    )
    .join('');

  const alerts = DASHBOARD.alerts || [];
  const alertsHtml = alerts.length
    ? `<div class="alerts-panel">${alerts
        .map((a) => `<div class="alert-item alert-${a.type}">${a.message}</div>`)
        .join('')}</div>`
    : '';

  const askBoxHtml = isOwner
    ? `
    <h3>Ask about your property</h3>
    <div class="ask-box">
      <textarea id="owner-question" rows="2" placeholder="e.g. How much have I earned this month?"></textarea>
      <button class="btn" id="ask-btn">Ask</button>
      <div id="ask-answer" class="ask-answer"></div>
    </div>`
    : '';

  $('#content').innerHTML = `
    <h2>Dashboard</h2>
    <div class="stat-grid">
      <div class="stat-card"><div class="stat-value">${DASHBOARD.totalProperties}</div><div class="stat-label">Properties</div></div>
      <div class="stat-card"><div class="stat-value">${DASHBOARD.pendingCleaning}</div><div class="stat-label">Pending Cleaning Tasks</div></div>
    </div>
    ${alertsHtml}
    <h3>Upcoming Check-ins</h3>
    <table>
      <thead><tr><th>Property</th><th>Guest</th><th>Check-in</th><th>Check-out</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <h3>Property Performance</h3>
    <table>
      <thead><tr><th>Property</th><th>Income</th><th>Expenses</th><th>Fee %</th><th>Mgmt Fee</th><th>Owner Payout</th><th>Paid Out</th><th>Balance Due</th>${!isOwner ? '<th></th>' : ''}</tr></thead>
      <tbody>${summaryRows}</tbody>
    </table>
    ${askBoxHtml}
  `;

  $all('[data-statement]').forEach((btn) =>
    btn.addEventListener('click', () => draftStatement(Number(btn.dataset.statement)))
  );

  $('#ask-btn')?.addEventListener('click', async () => {
    const question = $('#owner-question').value.trim();
    if (!question) return;
    $('#ask-answer').textContent = 'Thinking…';
    try {
      const result = await api('/ai/ask-owner', { method: 'POST', body: { question } });
      $('#ask-answer').textContent = result.answer;
    } catch (err) {
      $('#ask-answer').textContent = err.message;
    }
  });
}

async function draftStatement(propertyId) {
  openModal('Owner Statement', `<p id="statement-text" class="statement-text">Drafting…</p>`, async () => closeModal());
  try {
    const result = await api('/ai/owner-statement', { method: 'POST', body: { propertyId } });
    $('#statement-text').textContent = result.statement;
  } catch (err) {
    $('#statement-text').textContent = err.message;
  }
}

// ---------------- prospects ----------------
function leadStatusClass(status) {
  if (status === 'signed') return 'done';
  if (status === 'lost') return 'cancelled';
  return 'pending';
}

async function renderProspects() {
  $('#content').innerHTML = `<h2>Prospects</h2><p class="hint">Loading…</p>`;
  let leads;
  try {
    leads = await api('/leads');
  } catch (err) {
    $('#content').innerHTML = `<h2>Prospects</h2><p>${err.message}</p>`;
    return;
  }
  DATA.leads = leads;

  const rows = DATA.leads
    .map(
      (l) => `
    <tr>
      <td>${l.name}</td>
      <td>${l.propertyName || ''}</td>
      <td>${l.email}</td>
      <td>${l.phone || ''}</td>
      <td><span class="status-pill status-${leadStatusClass(l.status)}">${l.status}</span></td>
      <td>${l.source === 'landing_page' ? 'Website' : 'Manual'}</td>
      <td class="actions">
        <span class="row-actions">
          <button class="btn secondary small" data-edit="${l.id}">Edit</button>
          <button class="btn danger small" data-delete="${l.id}">Delete</button>
        </span>
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="7">No prospects yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Prospects</h2>
      <button class="btn" id="add-lead">+ Add Prospect</button>
    </div>
    <table>
      <thead><tr><th>Name</th><th>Property</th><th>Email</th><th>Phone</th><th>Status</th><th>Source</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-lead')?.addEventListener('click', () => openLeadForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openLeadForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this prospect?')) return;
      await api(`/leads/${btn.dataset.delete}`, { method: 'DELETE' });
      renderProspects();
    })
  );
}

function openLeadForm(id) {
  const l = id ? DATA.leads.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Prospect' : 'Add Prospect', `
    <label>Name</label>
    <input id="f-name" value="${l ? l.name : ''}">
    <label>Email</label>
    <input id="f-email" type="email" value="${l ? l.email : ''}">
    <label>Phone</label>
    <input id="f-phone" value="${l ? l.phone || '' : ''}">
    <label>Property Name / Location</label>
    <input id="f-property-name" value="${l ? l.propertyName || '' : ''}">
    <label>Property Address</label>
    <input id="f-property-address" value="${l ? l.propertyAddress || '' : ''}">
    <label>Bedrooms</label>
    <input id="f-bedrooms" type="number" min="0" value="${l ? l.bedrooms || '' : ''}">
    <label>Status</label>
    <select id="f-status">
      ${['new', 'contacted', 'negotiating', 'signed', 'lost']
        .map((s) => `<option value="${s}" ${l && l.status === s ? 'selected' : ''}>${s}</option>`)
        .join('')}
    </select>
    <label>Notes</label>
    <textarea id="f-notes" rows="3">${l ? l.notes || '' : ''}</textarea>
    ${id ? `
      <label>Outreach Draft</label>
      <textarea id="f-outreach" rows="5">${l ? l.outreachDraft || '' : ''}</textarea>
      <p class="link-toggle" id="draft-outreach">✨ Draft outreach with AI</p>
      <p id="ai-status" class="hint"></p>
    ` : ''}
  `, async () => {
    const body = {
      name: $('#f-name').value,
      email: $('#f-email').value,
      phone: $('#f-phone').value,
      propertyName: $('#f-property-name').value,
      propertyAddress: $('#f-property-address').value,
      bedrooms: Number($('#f-bedrooms').value) || 0,
      status: $('#f-status').value,
      notes: $('#f-notes').value,
      outreachDraft: id ? $('#f-outreach').value : '',
    };
    if (id) await api(`/leads/${id}`, { method: 'PUT', body });
    else await api('/leads', { method: 'POST', body });
    closeModal();
    renderProspects();
  });

  $('#draft-outreach')?.addEventListener('click', async () => {
    $('#ai-status').textContent = 'Drafting…';
    try {
      const result = await api('/ai/draft-outreach', { method: 'POST', body: { leadId: id } });
      $('#f-outreach').value = result.outreachDraft;
      $('#ai-status').textContent = '';
    } catch (err) {
      $('#ai-status').textContent = err.message;
    }
  });
}

// ---------------- properties ----------------
function renderProperties() {
  const rows = DATA.properties
    .map(
      (p) => `
    <tr>
      <td>${p.name}</td>
      <td>${p.address || ''}</td>
      <td>${p.bedrooms ?? ''}</td>
      <td>${p.bathrooms ?? ''}</td>
      <td>${p.ownerName || '—'}</td>
      <td>${p.notes || ''}</td>
      <td class="actions">
        ${canWrite('properties') ? `
          <span class="row-actions">
            <button class="btn secondary small" data-edit="${p.id}">Edit</button>
            <button class="btn danger small" data-delete="${p.id}">Delete</button>
          </span>` : ''}
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="7">No properties yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Properties</h2>
      ${canWrite('properties') ? `<button class="btn" id="add-property">+ Add Property</button>` : ''}
    </div>
    <table>
      <thead><tr><th>Name</th><th>Address</th><th>Bedrooms</th><th>Bathrooms</th><th>Owner</th><th>Notes</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-property')?.addEventListener('click', () => openPropertyForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openPropertyForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteItem('properties', Number(btn.dataset.delete), renderProperties))
  );
}

function openPropertyForm(id) {
  const p = id ? DATA.properties.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Property' : 'Add Property', `
    <label>Name</label>
    <input id="f-name" value="${p ? p.name : ''}">
    <label>Address</label>
    <input id="f-address" value="${p ? p.address || '' : ''}">
    <label>Bedrooms</label>
    <input id="f-bedrooms" type="number" min="0" value="${p ? p.bedrooms ?? '' : ''}">
    <label>Bathrooms</label>
    <input id="f-bathrooms" type="number" min="0" value="${p ? p.bathrooms ?? '' : ''}">
    <label>Notes</label>
    <textarea id="f-notes" rows="3">${p ? p.notes || '' : ''}</textarea>
    <label>Management Fee (%)</label>
    <input id="f-commission" type="number" min="0" max="100" step="0.1" value="${p ? p.commissionPercent ?? 0 : 0}">
    <label>Owner</label>
    <select id="f-ownerId">
      <option value="">— No owner assigned —</option>
      ${ownerOptions(p ? p.ownerId : undefined)}
    </select>
    <p class="link-toggle" id="toggle-new-owner">+ Add a new owner instead</p>
    <div id="new-owner-fields" class="hidden">
      <label>Owner Name</label>
      <input id="f-owner-name">
      <label>Owner Username</label>
      <input id="f-owner-username">
      <label>Owner Password</label>
      <input id="f-owner-password" type="password">
    </div>
  `, async () => {
    let ownerId = $('#f-ownerId').value ? Number($('#f-ownerId').value) : null;
    const newOwnerName = $('#f-owner-name').value.trim();
    if (newOwnerName) {
      const newOwner = await api('/users', {
        method: 'POST',
        body: {
          name: newOwnerName,
          username: $('#f-owner-username').value.trim(),
          password: $('#f-owner-password').value,
          role: 'owner',
        },
      });
      ownerId = newOwner.id;
    }
    const body = {
      name: $('#f-name').value,
      address: $('#f-address').value,
      bedrooms: Number($('#f-bedrooms').value) || 0,
      bathrooms: Number($('#f-bathrooms').value) || 0,
      notes: $('#f-notes').value,
      commissionPercent: Number($('#f-commission').value) || 0,
      ownerId,
    };
    if (id) await api(`/properties/${id}`, { method: 'PUT', body });
    else await api('/properties', { method: 'POST', body });
    await loadAllData();
    closeModal();
    renderProperties();
  });

  $('#toggle-new-owner').addEventListener('click', () => {
    $('#new-owner-fields').classList.toggle('hidden');
  });
}

// ---------------- guests ----------------
function renderGuests() {
  const rows = DATA.guests
    .map(
      (g) => `
    <tr>
      <td>${g.name}</td>
      <td>${g.email || ''}</td>
      <td>${g.phone || ''}</td>
      <td>${g.notes || ''}</td>
      <td class="actions">
        ${canWrite('guests') ? `
          <span class="row-actions">
            <button class="btn secondary small" data-edit="${g.id}">Edit</button>
            <button class="btn danger small" data-delete="${g.id}">Delete</button>
          </span>` : ''}
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="5">No guests yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Guests</h2>
      ${canWrite('guests') ? `<button class="btn" id="add-guest">+ Add Guest</button>` : ''}
    </div>
    <table>
      <thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Notes</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-guest')?.addEventListener('click', () => openGuestForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openGuestForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteItem('guests', Number(btn.dataset.delete), renderGuests))
  );
}

function openGuestForm(id) {
  const g = id ? DATA.guests.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Guest' : 'Add Guest', `
    <label>Name</label>
    <input id="f-name" value="${g ? g.name : ''}">
    <label>Email</label>
    <input id="f-email" type="email" value="${g ? g.email || '' : ''}">
    <label>Phone</label>
    <input id="f-phone" value="${g ? g.phone || '' : ''}">
    <label>Notes</label>
    <textarea id="f-notes" rows="3">${g ? g.notes || '' : ''}</textarea>
  `, async () => {
    const body = {
      name: $('#f-name').value,
      email: $('#f-email').value,
      phone: $('#f-phone').value,
      notes: $('#f-notes').value,
    };
    if (id) await api(`/guests/${id}`, { method: 'PUT', body });
    else await api('/guests', { method: 'POST', body });
    await loadAllData();
    closeModal();
    renderGuests();
  });
}

// ---------------- bookings ----------------
function renderBookings() {
  const rows = DATA.bookings
    .map(
      (b) => `
    <tr>
      <td>${propertyName(b.propertyId)}</td>
      <td>${guestName(b.guestId)}</td>
      <td>${b.checkIn}</td>
      <td>${b.checkOut}</td>
      <td>${b.guests ?? ''}</td>
      <td><span class="status-pill status-${b.status}">${b.status}</span></td>
      <td>${money(b.totalAmount)}</td>
      <td class="actions">
        ${canWrite('bookings') ? `
          <span class="row-actions">
            <button class="btn secondary small" data-edit="${b.id}">Edit</button>
            <button class="btn danger small" data-delete="${b.id}">Delete</button>
          </span>` : ''}
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="8">No bookings yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Bookings</h2>
      ${canWrite('bookings') ? `<button class="btn" id="add-booking">+ Add Booking</button>` : ''}
    </div>
    <table>
      <thead><tr><th>Property</th><th>Guest</th><th>Check-in</th><th>Check-out</th><th>Guests</th><th>Status</th><th>Total</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-booking')?.addEventListener('click', () => openBookingForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openBookingForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteItem('bookings', Number(btn.dataset.delete), renderBookings))
  );
}

function openBookingForm(id) {
  const b = id ? DATA.bookings.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Booking' : 'Add Booking', `
    <label>Property</label>
    <select id="f-propertyId">${propertyOptions(b ? b.propertyId : undefined)}</select>
    <label>Guest</label>
    <select id="f-guestId">${guestOptions(b ? b.guestId : undefined)}</select>
    <label>Check-in</label>
    <input id="f-checkIn" type="date" value="${b ? b.checkIn : ''}">
    <label>Check-out</label>
    <input id="f-checkOut" type="date" value="${b ? b.checkOut : ''}">
    <label>Guests</label>
    <input id="f-guests" type="number" min="1" value="${b ? b.guests ?? 1 : 1}">
    <label>Status</label>
    <select id="f-status">
      ${['confirmed', 'pending', 'cancelled']
        .map((s) => `<option value="${s}" ${b && b.status === s ? 'selected' : ''}>${s}</option>`)
        .join('')}
    </select>
    <label>Total Amount</label>
    <input id="f-totalAmount" type="number" step="0.01" value="${b ? b.totalAmount : ''}">
  `, async () => {
    const body = {
      propertyId: Number($('#f-propertyId').value),
      guestId: Number($('#f-guestId').value),
      checkIn: $('#f-checkIn').value,
      checkOut: $('#f-checkOut').value,
      guests: Number($('#f-guests').value) || 1,
      status: $('#f-status').value,
      totalAmount: Number($('#f-totalAmount').value) || 0,
    };
    if (id) await api(`/bookings/${id}`, { method: 'PUT', body });
    else await api('/bookings', { method: 'POST', body });
    await loadAllData();
    closeModal();
    renderBookings();
  });
}

// ---------------- cleaning ----------------
function renderCleaning() {
  const rows = DATA.cleaningTasks
    .map(
      (t) => `
    <tr>
      <td>${propertyName(t.propertyId)}</td>
      <td>${t.date}</td>
      <td>${t.assignedTo || ''}</td>
      <td><span class="status-pill status-${t.status}">${t.status}</span></td>
      <td>${t.notes || ''}</td>
      <td class="actions">
        ${canWrite('cleaningTasks') ? `
          <span class="row-actions">
            <button class="btn secondary small" data-edit="${t.id}">Edit</button>
            <button class="btn danger small" data-delete="${t.id}">Delete</button>
          </span>` : ''}
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="6">No cleaning tasks yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Cleaning</h2>
      ${canWrite('cleaningTasks') ? `<button class="btn" id="add-cleaning">+ Add Task</button>` : ''}
    </div>
    <table>
      <thead><tr><th>Property</th><th>Date</th><th>Assigned To</th><th>Status</th><th>Notes</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-cleaning')?.addEventListener('click', () => openCleaningForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openCleaningForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteItem('cleaningTasks', Number(btn.dataset.delete), renderCleaning))
  );
}

function openCleaningForm(id) {
  const t = id ? DATA.cleaningTasks.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Cleaning Task' : 'Add Cleaning Task', `
    <label>Property</label>
    <select id="f-propertyId">${propertyOptions(t ? t.propertyId : undefined)}</select>
    <label>Date</label>
    <input id="f-date" type="date" value="${t ? t.date : ''}">
    <label>Assigned To</label>
    <input id="f-assignedTo" value="${t ? t.assignedTo || '' : ''}">
    <label>Status</label>
    <select id="f-status">
      ${['pending', 'in-progress', 'done']
        .map((s) => `<option value="${s}" ${t && t.status === s ? 'selected' : ''}>${s}</option>`)
        .join('')}
    </select>
    <label>Notes</label>
    <textarea id="f-notes" rows="3">${t ? t.notes || '' : ''}</textarea>
  `, async () => {
    const body = {
      propertyId: Number($('#f-propertyId').value),
      date: $('#f-date').value,
      assignedTo: $('#f-assignedTo').value,
      status: $('#f-status').value,
      notes: $('#f-notes').value,
    };
    if (id) await api(`/cleaningTasks/${id}`, { method: 'PUT', body });
    else await api('/cleaningTasks', { method: 'POST', body });
    await loadAllData();
    closeModal();
    renderCleaning();
  });
}

// ---------------- finance ----------------
function renderFinance() {
  const rows = DATA.transactions
    .map(
      (t) => `
    <tr>
      <td>${propertyName(t.propertyId)}</td>
      <td>${t.date}</td>
      <td class="${t.type === 'income' ? 'amount-income' : 'amount-expense'}">${t.type}</td>
      <td>${t.category || ''}</td>
      <td class="${t.type === 'income' ? 'amount-income' : 'amount-expense'}">${money(t.amount)}</td>
      <td>${t.description || ''}</td>
      <td class="actions">
        ${canWrite('transactions') ? `
          <span class="row-actions">
            <button class="btn secondary small" data-edit="${t.id}">Edit</button>
            <button class="btn danger small" data-delete="${t.id}">Delete</button>
          </span>` : ''}
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="7">No transactions yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Finance</h2>
      ${canWrite('transactions') ? `<button class="btn" id="add-transaction">+ Add Transaction</button>` : ''}
    </div>
    <table>
      <thead><tr><th>Property</th><th>Date</th><th>Type</th><th>Category</th><th>Amount</th><th>Description</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-transaction')?.addEventListener('click', () => openTransactionForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openTransactionForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteItem('transactions', Number(btn.dataset.delete), renderFinance))
  );
}

function openTransactionForm(id) {
  const t = id ? DATA.transactions.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Transaction' : 'Add Transaction', `
    <label>Property</label>
    <select id="f-propertyId">${propertyOptions(t ? t.propertyId : undefined)}</select>
    <label>Date</label>
    <input id="f-date" type="date" value="${t ? t.date : ''}">
    <label>Type</label>
    <select id="f-type">
      ${['income', 'expense']
        .map((s) => `<option value="${s}" ${t && t.type === s ? 'selected' : ''}>${s}</option>`)
        .join('')}
    </select>
    <label>Category</label>
    <input id="f-category" value="${t ? t.category || '' : ''}">
    <p class="link-toggle" id="suggest-category">✨ Suggest category with AI</p>
    <label>Amount</label>
    <input id="f-amount" type="number" step="0.01" value="${t ? t.amount : ''}">
    <label>Description</label>
    <input id="f-description" value="${t ? t.description || '' : ''}">
  `, async () => {
    const body = {
      propertyId: Number($('#f-propertyId').value),
      date: $('#f-date').value,
      type: $('#f-type').value,
      category: $('#f-category').value,
      amount: Number($('#f-amount').value) || 0,
      currency: 'USD',
      description: $('#f-description').value,
    };
    if (id) await api(`/transactions/${id}`, { method: 'PUT', body });
    else await api('/transactions', { method: 'POST', body });
    await loadAllData();
    closeModal();
    renderFinance();
  });

  $('#suggest-category').addEventListener('click', async () => {
    const description = $('#f-description').value || $('#f-category').value;
    try {
      const result = await api('/ai/categorize', {
        method: 'POST',
        body: { description, type: $('#f-type').value },
      });
      $('#f-category').value = result.category;
    } catch (err) {
      alert(err.message);
    }
  });
}

// ---------------- payouts ----------------
function renderPayouts() {
  const rows = DATA.payouts
    .map(
      (po) => `
    <tr>
      <td>${propertyName(po.propertyId)}</td>
      <td>${po.date}</td>
      <td>${money(po.amount)}</td>
      <td><span class="status-pill status-${po.status === 'paid' ? 'done' : 'pending'}">${po.status}</span></td>
      <td>${po.notes || ''}</td>
      <td class="actions">
        ${canWrite('payouts') ? `
          <span class="row-actions">
            <button class="btn secondary small" data-edit="${po.id}">Edit</button>
            <button class="btn danger small" data-delete="${po.id}">Delete</button>
          </span>` : ''}
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="6">No payouts yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Payouts</h2>
      ${canWrite('payouts') ? `<button class="btn" id="add-payout">+ Add Payout</button>` : ''}
    </div>
    <table>
      <thead><tr><th>Property</th><th>Date</th><th>Amount</th><th>Status</th><th>Notes</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-payout')?.addEventListener('click', () => openPayoutForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openPayoutForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteItem('payouts', Number(btn.dataset.delete), renderPayouts))
  );
}

function openPayoutForm(id) {
  const po = id ? DATA.payouts.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Payout' : 'Add Payout', `
    <label>Property</label>
    <select id="f-propertyId">${propertyOptions(po ? po.propertyId : undefined)}</select>
    <label>Date</label>
    <input id="f-date" type="date" value="${po ? po.date : ''}">
    <label>Amount</label>
    <input id="f-amount" type="number" step="0.01" value="${po ? po.amount : ''}">
    <label>Status</label>
    <select id="f-status">
      ${['paid', 'pending']
        .map((s) => `<option value="${s}" ${po && po.status === s ? 'selected' : ''}>${s}</option>`)
        .join('')}
    </select>
    <label>Notes</label>
    <textarea id="f-notes" rows="3">${po ? po.notes || '' : ''}</textarea>
  `, async () => {
    const body = {
      propertyId: Number($('#f-propertyId').value),
      date: $('#f-date').value,
      amount: Number($('#f-amount').value) || 0,
      status: $('#f-status').value,
      notes: $('#f-notes').value,
    };
    if (id) await api(`/payouts/${id}`, { method: 'PUT', body });
    else await api('/payouts', { method: 'POST', body });
    await loadAllData();
    closeModal();
    renderPayouts();
  });
}

// ---------------- guest messages ----------------
function renderMessages() {
  const rows = DATA.messages
    .map(
      (m) => `
    <tr>
      <td>${propertyName(m.propertyId)}</td>
      <td>${guestName(m.guestId)}</td>
      <td>${m.channel || ''}</td>
      <td>${(m.guestMessage || '').slice(0, 60)}${(m.guestMessage || '').length > 60 ? '…' : ''}</td>
      <td><span class="status-pill status-${m.status === 'sent' ? 'done' : 'pending'}">${m.status}</span></td>
      <td class="actions">
        ${canWrite('messages') ? `
          <span class="row-actions">
            <button class="btn secondary small" data-edit="${m.id}">Edit</button>
            <button class="btn danger small" data-delete="${m.id}">Delete</button>
          </span>` : ''}
      </td>
    </tr>`
    )
    .join('') || `<tr class="empty-row"><td colspan="6">No guest messages yet</td></tr>`;

  $('#content').innerHTML = `
    <div class="section-header">
      <h2>Messages</h2>
      ${canWrite('messages') ? `<button class="btn" id="add-message">+ Log Guest Message</button>` : ''}
    </div>
    <table>
      <thead><tr><th>Property</th><th>Guest</th><th>Channel</th><th>Message</th><th>Status</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  `;

  $('#add-message')?.addEventListener('click', () => openMessageForm());
  $all('[data-edit]').forEach((btn) =>
    btn.addEventListener('click', () => openMessageForm(Number(btn.dataset.edit)))
  );
  $all('[data-delete]').forEach((btn) =>
    btn.addEventListener('click', () => deleteItem('messages', Number(btn.dataset.delete), renderMessages))
  );
}

function openMessageForm(id) {
  const m = id ? DATA.messages.find((x) => x.id === id) : null;
  openModal(id ? 'Edit Guest Message' : 'Log Guest Message', `
    <label>Property</label>
    <select id="f-propertyId">${propertyOptions(m ? m.propertyId : undefined)}</select>
    <label>Guest</label>
    <select id="f-guestId">${guestOptions(m ? m.guestId : undefined)}</select>
    <label>Channel</label>
    <select id="f-channel">
      ${['Airbnb', 'Booking.com', 'WhatsApp', 'Email', 'Other']
        .map((c) => `<option value="${c}" ${m && m.channel === c ? 'selected' : ''}>${c}</option>`)
        .join('')}
    </select>
    <label>Guest's Message</label>
    <textarea id="f-guest-message" rows="3">${m ? m.guestMessage || '' : ''}</textarea>
    ${id ? `
      <label>Draft Reply</label>
      <textarea id="f-draft-reply" rows="4">${m ? m.draftReply || '' : ''}</textarea>
      <p class="link-toggle" id="draft-with-ai">✨ Draft reply with AI</p>
      <p id="ai-status" class="hint"></p>
      <label>Status</label>
      <select id="f-status">
        ${['draft', 'sent']
          .map((s) => `<option value="${s}" ${m && m.status === s ? 'selected' : ''}>${s}</option>`)
          .join('')}
      </select>
    ` : ''}
  `, async () => {
    const body = {
      propertyId: Number($('#f-propertyId').value),
      guestId: Number($('#f-guestId').value),
      channel: $('#f-channel').value,
      guestMessage: $('#f-guest-message').value,
      draftReply: id ? $('#f-draft-reply').value : '',
      status: id ? $('#f-status').value : 'draft',
    };
    if (id) await api(`/messages/${id}`, { method: 'PUT', body });
    else await api('/messages', { method: 'POST', body });
    await loadAllData();
    closeModal();
    renderMessages();
  });

  $('#draft-with-ai')?.addEventListener('click', async () => {
    $('#ai-status').textContent = 'Drafting…';
    try {
      const result = await api('/ai/draft-reply', { method: 'POST', body: { messageId: id } });
      $('#f-draft-reply').value = result.draftReply;
      $('#ai-status').textContent = '';
    } catch (err) {
      $('#ai-status').textContent = err.message;
    }
  });
}

// ---------------- shared: modal + delete ----------------
function openModal(title, bodyHtml, onSave) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = `
    <div class="modal-body">${bodyHtml}</div>
    <div class="modal-actions">
      <button class="btn secondary" id="modal-cancel">Cancel</button>
      <button class="btn" id="modal-save">Save</button>
    </div>
  `;
  $('#modal-overlay').classList.remove('hidden');
  $('#modal-cancel').addEventListener('click', closeModal);
  $('#modal-save').addEventListener('click', async () => {
    try { await onSave(); } catch (err) { alert(err.message); }
  });
}
function closeModal() {
  $('#modal-overlay').classList.add('hidden');
}
$('#modal-close').addEventListener('click', closeModal);

async function deleteItem(resource, id, rerender) {
  if (!confirm('Delete this item?')) return;
  await api(`/${resource}/${id}`, { method: 'DELETE' });
  await loadAllData();
  rerender();
}

// ---------------- init ----------------
(async function init() {
  if (TOKEN) {
    try { await boot(); } catch { logout(); }
  }
})();
