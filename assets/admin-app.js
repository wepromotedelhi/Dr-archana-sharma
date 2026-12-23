/**
 * Simple zero-Firebase password-only Admin Panel for Dr. Archana Sharma – Naraina Dental Centre.
 * Security:
 *  - Session Bearer token lives strictly in JS memory (never localStorage/sessionStorage).
 *  - All untrusted lead fields are rendered strictly via textContent (zero innerHTML).
 *  - No window.alert / window.confirm / window.open calls.
 */

const CHANNEL_LABELS = {
  appointment: 'Appointment',
  contact: 'Contact Form',
  whatsapp_click: 'WhatsApp Click',
  phone_click: 'Phone Click',
  manual: 'Manual Entry',
};

const STATUS_OPTIONS = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'booked', label: 'Booked' },
  { value: 'closed', label: 'Closed' },
];

const state = {
  token: null, // In-memory Bearer token only
  envManaged: false,
  storageReady: true,
  mode: 'server',
  leads: [],
  activeType: 'all',
  activeStatus: 'all',
  searchTerm: '',
  selectedLead: null,
  deleteArmedId: null,
};

const el = (id) => document.getElementById(id);

function showView(viewId) {
  for (const id of ['view-loading', 'view-setup', 'view-login', 'view-app']) {
    el(id)?.classList.toggle('hidden', id !== viewId);
  }
}

function showBanner(message, tone = 'info') {
  const banner = el('status-banner');
  const text = el('status-banner-text');
  if (!banner || !text) return;
  banner.className = `banner banner-${tone}`;
  text.textContent = message;
  banner.classList.remove('hidden');
}

function hideBanner() {
  el('status-banner')?.classList.add('hidden');
}

function setInlineError(id, msg) {
  const node = el(id);
  if (!node) return;
  if (!msg) {
    node.textContent = '';
    node.classList.add('hidden');
  } else {
    node.textContent = msg;
    node.classList.remove('hidden');
  }
}

function togglePasswordInput(inputId, btnId) {
  const input = el(inputId);
  const btn = el(btnId);
  if (!input || !btn) return;
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  btn.textContent = showing ? 'Show' : 'Hide';
}

function createTextEl(tag, text, className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

function formatDate(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return '—';
  }
}

function cleanDigits(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

function makeTelHref(phone) {
  const digits = cleanDigits(phone);
  return digits ? `tel:+${digits}` : '';
}

function makeWhatsappReplyHref(lead) {
  const digits = cleanDigits(lead?.phone);
  if (!digits) return '';
  const name = (lead?.name || '').trim();
  const topic = (lead?.treatment || lead?.subject || '').trim();
  const greeting = name ? `Hello ${name},` : 'Hello,';
  const context = topic ? ` regarding your ${topic} enquiry` : ' regarding your dental enquiry';
  const text = `${greeting} this is Dr. Archana Sharma – Naraina Dental Centre${context}. How may we help you confirm your visit?`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

async function apiRequest(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({ ok: false, message: 'Server response error.' }));
  if (response.status === 401 && state.token && !url.endsWith('/login') && !url.endsWith('/password')) {
    state.token = null;
    state.leads = [];
    setInlineError('login-error', 'Session expired. Please log in again.');
    showView('view-login');
  }
  return { ok: response.ok && Boolean(data.ok), status: response.status, data };
}

function updateKpis() {
  const total = state.leads.length;
  let newCount = 0;
  let formCount = 0;
  let clickCount = 0;
  for (const lead of state.leads) {
    if (lead.status === 'new') newCount += 1;
    if (lead.type === 'appointment' || lead.type === 'contact') formCount += 1;
    if (lead.type === 'whatsapp_click' || lead.type === 'phone_click') clickCount += 1;
  }
  el('kpi-total').textContent = String(total);
  el('kpi-new').textContent = String(newCount);
  el('kpi-forms').textContent = String(formCount);
  el('kpi-clicks').textContent = String(clickCount);
}

function getFilteredLeads() {
  const q = state.searchTerm.trim().toLowerCase();
  return state.leads.filter((lead) => {
    if (state.activeType !== 'all' && lead.type !== state.activeType) return false;
    if (state.activeStatus !== 'all' && lead.status !== state.activeStatus) return false;
    if (!q) return true;
    const haystack = [
      lead.name,
      lead.phone,
      lead.email,
      lead.subject,
      lead.branch,
      lead.treatment,
      lead.preferredDate,
      lead.preferredTime,
      lead.message,
      lead.source,
      lead.pagePath,
      lead.pageTitle,
      lead.adminNotes,
      CHANNEL_LABELS[lead.type] || lead.type,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

async function loadLeads() {
  const btn = el('btn-refresh');
  if (btn) btn.disabled = true;
  try {
    const res = await apiRequest('/api/admin/leads');
    if (res.ok) {
      state.leads = Array.isArray(res.data.leads) ? res.data.leads : [];
      const nowLabel = new Intl.DateTimeFormat('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }).format(new Date());
      el('last-refreshed').textContent = `Last updated at ${nowLabel}`;
      renderDashboard();
    } else if (res.status !== 401) {
      showBanner(res.data.message || 'Could not load leads.', 'error');
    }
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function updateLeadStatus(lead, newStatus, selectNode) {
  if (!lead || lead.status === newStatus) return;
  const previous = lead.status;
  if (selectNode) selectNode.disabled = true;
  const res = await apiRequest(`/api/admin/leads/${encodeURIComponent(lead.id)}`, {
    method: 'PATCH',
    body: { status: newStatus },
  });
  if (res.ok) {
    lead.status = newStatus;
    if (selectNode) selectNode.className = `status-select status-${newStatus}`;
    updateKpis();
    showBanner(`Status updated to "${newStatus}".`, 'ok');
  } else {
    if (selectNode) {
      selectNode.value = previous;
      selectNode.className = `status-select status-${previous}`;
    }
    showBanner(res.data.message || 'Could not update status.', 'error');
  }
  if (selectNode) selectNode.disabled = false;
}

function renderDashboard() {
  updateKpis();
  const filtered = getFilteredLeads();
  el('visible-count').textContent = `Showing ${filtered.length} lead${filtered.length === 1 ? '' : 's'}`;

  const tbody = el('leads-tbody');
  const empty = el('empty-state');
  tbody.replaceChildren();

  if (filtered.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  for (const lead of filtered) {
    const tr = document.createElement('tr');

    const tdDate = document.createElement('td');
    tdDate.className = 'tabular';
    tdDate.appendChild(createTextEl('div', formatDate(lead.createdAt), 'lead-title'));
    if (lead.source) tdDate.appendChild(createTextEl('div', lead.source, 'lead-sub'));
    tr.appendChild(tdDate);

    const tdChan = document.createElement('td');
    const safeType = CHANNEL_LABELS[lead.type] ? lead.type : 'contact';
    tdChan.appendChild(createTextEl('span', CHANNEL_LABELS[safeType], `badge badge-${safeType}`));
    tr.appendChild(tdChan);

    const tdContact = document.createElement('td');
    const displayName =
      lead.name ||
      (lead.type === 'whatsapp_click'
        ? 'Website Visitor (WhatsApp)'
        : lead.type === 'phone_click'
          ? 'Website Visitor (Call)'
          : 'Website Visitor');
    tdContact.appendChild(createTextEl('div', displayName, 'lead-title'));
    if (lead.phone) tdContact.appendChild(createTextEl('div', lead.phone, 'lead-sub tabular'));
    if (lead.email) tdContact.appendChild(createTextEl('div', lead.email, 'lead-sub'));
    if (lead.branch) tdContact.appendChild(createTextEl('div', lead.branch, 'lead-sub'));
    tr.appendChild(tdContact);

    const tdQuery = document.createElement('td');
    const queryWrap = createTextEl('div', '', 'lead-query');
    if (lead.treatment || lead.subject) {
      queryWrap.appendChild(createTextEl('div', lead.treatment || lead.subject, 'lead-title'));
    }
    if (lead.preferredDate || lead.preferredTime) {
      const slot = [lead.preferredDate, lead.preferredTime].filter(Boolean).join(' • ');
      queryWrap.appendChild(createTextEl('div', `Slot: ${slot}`, 'lead-sub'));
    }
    if (lead.message) queryWrap.appendChild(createTextEl('div', lead.message, 'lead-query-clamped'));
    if (lead.pagePath) queryWrap.appendChild(createTextEl('div', `Page: ${lead.pagePath}`, 'lead-sub'));
    if (lead.adminNotes) queryWrap.appendChild(createTextEl('div', `Note: ${lead.adminNotes}`, 'lead-sub'));
    tdQuery.appendChild(queryWrap);
    tr.appendChild(tdQuery);

    const tdStatus = document.createElement('td');
    const sel = document.createElement('select');
    const curStatus = STATUS_OPTIONS.some((o) => o.value === lead.status) ? lead.status : 'new';
    sel.className = `status-select status-${curStatus}`;
    sel.setAttribute('aria-label', `Status for ${displayName}`);
    for (const opt of STATUS_OPTIONS) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      if (opt.value === curStatus) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => updateLeadStatus(lead, sel.value, sel));
    tdStatus.appendChild(sel);
    tr.appendChild(tdStatus);

    const tdAct = document.createElement('td');
    const act = createTextEl('div', '', 'row-actions');
    const viewBtn = createTextEl('button', 'Details / Notes', 'btn btn-sm btn-outline');
    viewBtn.type = 'button';
    viewBtn.addEventListener('click', () => openDetailModal(lead));
    act.appendChild(viewBtn);

    const telHref = makeTelHref(lead.phone);
    if (telHref) {
      const callA = createTextEl('a', 'Call', 'btn btn-sm btn-outline');
      callA.href = telHref;
      act.appendChild(callA);
    }

    const waHref = makeWhatsappReplyHref(lead);
    if (waHref) {
      const waA = createTextEl('a', 'WhatsApp', 'btn btn-sm btn-whatsapp');
      waA.href = waHref;
      waA.target = '_blank';
      waA.rel = 'noopener noreferrer';
      act.appendChild(waA);
    }
    tdAct.appendChild(act);
    tr.appendChild(tdAct);
    tbody.appendChild(tr);
  }
}

function addDetailItem(container, label, value, fullWidth = false) {
  if (!value) return;
  const item = createTextEl('div', '', `detail-item${fullWidth ? ' full' : ''}`);
  item.appendChild(createTextEl('div', label, 'detail-label'));
  item.appendChild(createTextEl('div', value, 'detail-val'));
  container.appendChild(item);
}

function openDetailModal(lead) {
  state.selectedLead = lead;
  state.deleteArmedId = null;
  setInlineError('detail-error', '');
  el('detail-title').textContent = `${CHANNEL_LABELS[lead.type] || 'Lead'} — ${lead.name || 'Website Visitor'}`;

  const grid = el('detail-grid');
  grid.replaceChildren();
  addDetailItem(grid, 'Date & Time', formatDate(lead.createdAt));
  addDetailItem(grid, 'Channel / Source', `${CHANNEL_LABELS[lead.type] || lead.type} (${lead.source || '—'})`);
  addDetailItem(grid, 'Patient Name', lead.name);
  addDetailItem(grid, 'Phone', lead.phone);
  addDetailItem(grid, 'Email', lead.email);
  addDetailItem(grid, 'Branch', lead.branch);
  addDetailItem(grid, 'Treatment / Subject', lead.treatment || lead.subject);
  addDetailItem(grid, 'Preferred Slot', [lead.preferredDate, lead.preferredTime].filter(Boolean).join(' • '));
  addDetailItem(grid, 'Page Path', lead.pagePath);
  addDetailItem(grid, 'Referrer', lead.referrer);
  addDetailItem(grid, 'Query / WhatsApp Message', lead.message, true);

  el('detail-status').value = STATUS_OPTIONS.some((o) => o.value === lead.status) ? lead.status : 'new';
  el('detail-notes').value = lead.adminNotes || '';

  const telHref = makeTelHref(lead.phone);
  const callLink = el('detail-call-link');
  callLink.classList.toggle('hidden', !telHref);
  if (telHref) callLink.href = telHref;

  const waHref = makeWhatsappReplyHref(lead);
  const waLink = el('detail-wa-link');
  waLink.classList.toggle('hidden', !waHref);
  if (waHref) waLink.href = waHref;

  const delBtn = el('detail-delete-btn');
  delBtn.textContent = 'Delete';
  delBtn.className = 'btn btn-sm btn-danger-outline';

  el('modal-detail').classList.remove('hidden');
}

function closeDetailModal() {
  state.selectedLead = null;
  state.deleteArmedId = null;
  el('modal-detail').classList.add('hidden');
}

async function saveDetailChanges() {
  const lead = state.selectedLead;
  if (!lead) return;
  const saveBtn = el('detail-save-btn');
  saveBtn.disabled = true;
  setInlineError('detail-error', '');
  const status = el('detail-status').value;
  const adminNotes = el('detail-notes').value.trim().slice(0, 2000);
  const res = await apiRequest(`/api/admin/leads/${encodeURIComponent(lead.id)}`, {
    method: 'PATCH',
    body: { status, adminNotes },
  });
  saveBtn.disabled = false;
  if (res.ok) {
    lead.status = status;
    lead.adminNotes = adminNotes;
    renderDashboard();
    closeDetailModal();
    showBanner('Lead notes and status saved.', 'ok');
  } else {
    setInlineError('detail-error', res.data.message || 'Could not save changes.');
  }
}

async function handleDeleteLead() {
  const lead = state.selectedLead;
  if (!lead) return;
  const delBtn = el('detail-delete-btn');
  if (state.deleteArmedId !== lead.id) {
    state.deleteArmedId = lead.id;
    delBtn.textContent = 'Confirm Delete';
    delBtn.className = 'btn btn-sm btn-danger';
    return;
  }
  delBtn.disabled = true;
  const res = await apiRequest(`/api/admin/leads/${encodeURIComponent(lead.id)}`, {
    method: 'DELETE',
  });
  delBtn.disabled = false;
  if (res.ok) {
    state.leads = state.leads.filter((item) => item.id !== lead.id);
    renderDashboard();
    closeDetailModal();
    showBanner('Lead deleted.', 'info');
  } else {
    setInlineError('detail-error', res.data.message || 'Could not delete lead.');
    state.deleteArmedId = null;
    delBtn.textContent = 'Delete';
    delBtn.className = 'btn btn-sm btn-danger-outline';
  }
}

function escapeCsvCell(value) {
  let text = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCsv() {
  const rows = getFilteredLeads();
  if (!rows.length) {
    showBanner('No leads available to export.', 'info');
    return;
  }
  const headers = [
    'Date & Time',
    'Channel',
    'Source',
    'Status',
    'Name',
    'Phone',
    'Email',
    'Branch',
    'Treatment / Subject',
    'Preferred Date',
    'Preferred Time',
    'Query / Message',
    'Page Path',
    'Referrer',
    'Internal Notes',
  ];
  const lines = [headers.map(escapeCsvCell).join(',')];
  for (const lead of rows) {
    lines.push(
      [
        formatDate(lead.createdAt),
        CHANNEL_LABELS[lead.type] || lead.type,
        lead.source || '',
        lead.status || '',
        lead.name || '',
        lead.phone || '',
        lead.email || '',
        lead.branch || '',
        lead.treatment || lead.subject || '',
        lead.preferredDate || '',
        lead.preferredTime || '',
        lead.message || '',
        lead.pagePath || '',
        lead.referrer || '',
        lead.adminNotes || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `naraina-dental-leads-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function enterDashboard(token, envManaged) {
  state.token = token;
  state.envManaged = Boolean(envManaged);
  el('btn-open-pwd').classList.toggle('hidden', state.envManaged);
  const storageBanner = el('storage-banner');
  if (!state.storageReady) {
    el('storage-banner-text').textContent =
      'Cloudflare storage abhi connect nahi hai. Cloudflare Dashboard → Worker → Settings → Bindings mein KV namespace "LEADS_KV" add karein taaki sabhi leads permanent save hon.';
    storageBanner.classList.remove('hidden');
  } else {
    storageBanner.classList.add('hidden');
  }
  showView('view-app');
  await loadLeads();
}

function wireEvents() {
  el('btn-toggle-setup-pwd').addEventListener('click', () => togglePasswordInput('setup-password', 'btn-toggle-setup-pwd'));
  el('btn-toggle-login-pwd').addEventListener('click', () => togglePasswordInput('login-password', 'btn-toggle-login-pwd'));

  el('setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    setInlineError('setup-error', '');
    const password = el('setup-password').value.trim();
    const confirm = el('setup-confirm').value.trim();
    if (password.length < 6) {
      setInlineError('setup-error', 'Password kam se kam 6 characters ka hona chahiye.');
      return;
    }
    if (password !== confirm) {
      setInlineError('setup-error', 'Dono password match nahi kar rahe.');
      return;
    }
    const btn = el('btn-setup-submit');
    btn.disabled = true;
    const res = await apiRequest('/api/admin/setup', { method: 'POST', body: { password } });
    btn.disabled = false;
    if (res.ok && res.data.token) {
      el('setup-form').reset();
      await enterDashboard(res.data.token, res.data.envManaged);
      showBanner('Admin password set ho gaya hai!', 'ok');
    } else {
      setInlineError('setup-error', res.data.message || 'Password save nahi ho paya.');
    }
  });

  el('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    setInlineError('login-error', '');
    const password = el('login-password').value.trim();
    if (!password) {
      setInlineError('login-error', 'Kripya password dalein.');
      return;
    }
    const btn = el('btn-login-submit');
    btn.disabled = true;
    const res = await apiRequest('/api/admin/login', { method: 'POST', body: { password } });
    btn.disabled = false;
    if (res.ok && res.data.token) {
      el('login-password').value = '';
      await enterDashboard(res.data.token, res.data.envManaged);
    } else if (res.data.code === 'SETUP_REQUIRED') {
      showView('view-setup');
    } else {
      setInlineError('login-error', res.data.message || 'Galat password.');
    }
  });

  el('btn-logout').addEventListener('click', async () => {
    await apiRequest('/api/admin/logout', { method: 'POST' }).catch(() => {});
    state.token = null;
    state.leads = [];
    hideBanner();
    setInlineError('login-error', '');
    showView('view-login');
  });

  el('status-banner-close').addEventListener('click', hideBanner);
  el('btn-refresh').addEventListener('click', loadLeads);
  el('btn-export-csv').addEventListener('click', exportCsv);
  el('btn-add-lead').addEventListener('click', () => {
    el('manual-lead-form').reset();
    setInlineError('manual-error', '');
    el('modal-manual').classList.remove('hidden');
  });
  el('btn-open-pwd').addEventListener('click', () => {
    el('change-pwd-form').reset();
    setInlineError('pwd-error', '');
    el('modal-password').classList.remove('hidden');
  });

  el('channel-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    state.activeType = btn.dataset.type || 'all';
    for (const node of el('channel-tabs').querySelectorAll('.tab-btn')) {
      node.classList.toggle('active', node === btn);
    }
    renderDashboard();
  });
  el('status-filter').addEventListener('change', (e) => {
    state.activeStatus = e.target.value || 'all';
    renderDashboard();
  });
  el('search-input').addEventListener('input', (e) => {
    state.searchTerm = e.target.value || '';
    renderDashboard();
  });

  // Detail modal
  el('detail-close-x').addEventListener('click', closeDetailModal);
  el('detail-cancel-btn').addEventListener('click', closeDetailModal);
  el('detail-save-btn').addEventListener('click', saveDetailChanges);
  el('detail-delete-btn').addEventListener('click', handleDeleteLead);
  el('modal-detail').addEventListener('click', (e) => {
    if (e.target === el('modal-detail')) closeDetailModal();
  });

  // Manual modal
  const closeManual = () => el('modal-manual').classList.add('hidden');
  el('manual-close-x').addEventListener('click', closeManual);
  el('manual-cancel-btn').addEventListener('click', closeManual);
  el('modal-manual').addEventListener('click', (e) => {
    if (e.target === el('modal-manual')) closeManual();
  });
  el('manual-lead-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    setInlineError('manual-error', '');
    const btn = el('manual-submit-btn');
    btn.disabled = true;
    const res = await apiRequest('/api/admin/leads', {
      method: 'POST',
      body: {
        name: el('manual-name').value.trim(),
        phone: el('manual-phone').value.trim(),
        email: el('manual-email').value.trim(),
        branch: el('manual-branch').value,
        treatment: el('manual-treatment').value.trim(),
        status: el('manual-status').value,
        preferredDate: el('manual-date').value,
        preferredTime: el('manual-time').value.trim(),
        message: el('manual-message').value.trim(),
        adminNotes: el('manual-notes').value.trim(),
      },
    });
    btn.disabled = false;
    if (res.ok) {
      closeManual();
      showBanner('Manual lead added.', 'ok');
      await loadLeads();
    } else {
      setInlineError('manual-error', res.data.message || 'Could not add lead.');
    }
  });

  // Change password modal
  const closePwd = () => el('modal-password').classList.add('hidden');
  el('pwd-close-x').addEventListener('click', closePwd);
  el('pwd-cancel-btn').addEventListener('click', closePwd);
  el('modal-password').addEventListener('click', (e) => {
    if (e.target === el('modal-password')) closePwd();
  });
  el('change-pwd-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    setInlineError('pwd-error', '');
    const currentPassword = el('cur-pwd').value.trim();
    const newPassword = el('new-pwd').value.trim();
    const confirm = el('new-pwd-confirm').value.trim();
    if (newPassword.length < 6) {
      setInlineError('pwd-error', 'New password kam se kam 6 characters ka hona chahiye.');
      return;
    }
    if (newPassword !== confirm) {
      setInlineError('pwd-error', 'New password match nahi kar raha.');
      return;
    }
    const btn = el('pwd-submit-btn');
    btn.disabled = true;
    const res = await apiRequest('/api/admin/password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
    btn.disabled = false;
    if (res.ok) {
      closePwd();
      showBanner('Admin password updated successfully.', 'ok');
    } else {
      setInlineError('pwd-error', res.data.message || 'Password update nahi ho paya.');
    }
  });
}

async function bootstrap() {
  wireEvents();
  try {
    const res = await fetch('/api/admin/status', { cache: 'no-store' });
    const data = await res.json();
    state.envManaged = Boolean(data.envManaged);
    state.storageReady = data.storageReady !== false;
    state.mode = data.mode || 'server';

    if (!state.storageReady && !data.configured) {
      const warn = el('setup-storage-warn');
      warn.textContent =
        'Cloudflare Worker par "LEADS_KV" KV binding (ya "ADMIN_PASSWORD" secret) add karne ke baad ye live save karega.';
      warn.classList.remove('hidden');
    }
    showView(data.configured ? 'view-login' : 'view-setup');
  } catch {
    setInlineError('login-error', 'Backend se connect nahi ho paya. Kripya page reload karein.');
    showView('view-login');
  }
}

void bootstrap();
