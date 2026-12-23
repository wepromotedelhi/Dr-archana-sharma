/**
 * Admin Lead Management Dashboard for Dr. Archana Sharma – Naraina Dental Centre.
 * Uses Firebase v11.4.0 CDN ESM with Google Sign-In and Firestore.
 * Security: All untrusted lead fields are rendered strictly via textContent (zero innerHTML).
 */
import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  EmailAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  linkWithCredential,
  updatePassword,
  reauthenticateWithPopup,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  getDocFromServer,
  query,
  orderBy,
  limit,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

const PRIMARY_ADMIN_EMAIL = 'wepromote.in@gmail.com';
const MAX_LEADS_FETCH = 200;

const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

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
  auth: null,
  db: null,
  provider: null,
  user: null,
  isPrimaryAdmin: false,
  leads: [],
  admins: [],
  activeType: 'all',
  activeStatus: 'all',
  searchTerm: '',
  selectedLead: null,
  deleteArmedId: null,
  adminDeleteArmedUid: null,
};

const el = (id) => document.getElementById(id);

function handleFirestoreError(error, operationType, path) {
  const user = state.auth?.currentUser;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? false,
      isAnonymous: user?.isAnonymous ?? false,
      tenantId: user?.tenantId ?? null,
      providerInfo: (user?.providerData || []).map((provider) => ({
        providerId: provider.providerId,
        email: provider.email,
      })),
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  return errInfo;
}

function showView(viewId) {
  for (const id of ['view-loading', 'view-login', 'view-denied', 'view-app']) {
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
    node.classList.remove('inline-info');
    node.classList.add('inline-error');
    node.textContent = msg;
    node.classList.remove('hidden');
  }
}

function setInlineInfo(id, msg) {
  const node = el(id);
  if (!node) return;
  if (!msg) {
    node.textContent = '';
    node.classList.add('hidden');
  } else {
    node.classList.remove('inline-error');
    node.classList.add('inline-info');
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

function userHasPasswordProvider(user) {
  return Boolean(user?.providerData?.some((p) => p.providerId === 'password'));
}

function refreshPasswordButtonLabel(user) {
  const btn = el('btn-set-password');
  if (!btn) return;
  btn.textContent = userHasPasswordProvider(user) ? 'Change Password' : 'Set Password';
}

function explainPasswordAuthError(error) {
  const code = error?.code || '';
  if (code === 'auth/operation-not-allowed') {
    return 'Email/Password login abhi Firebase Console mein ON nahi hai. Firebase Console (project: clear-booking-5vg3r) → Authentication → Sign-in method → Email/Password ko Enable karein. Tab tak neeche "Continue with Google" se turant login kar sakte hain.';
  }
  if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
    return 'Password galat hai ya abhi password set nahi hua hai. Pehli baar "Continue with Google" se login karke "Set Password" dabayein, ya "Reset Password" try karein.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Bahut zyada attempts ho gaye hain. Kripya kuch minute baad try karein.';
  }
  if (code === 'auth/unauthorized-domain') {
    return `Ye domain (${window.location.hostname}) Firebase Authorized Domains mein add nahi hai.`;
  }
  if (code === 'auth/weak-password') {
    return 'Password kam se kam 8 characters ka aur strong hona chahiye.';
  }
  return 'Login nahi ho paya. Please check your password and try again.';
}

function formatDate(ts) {
  if (!ts) return 'Just now';
  try {
    const d = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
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

function createTextEl(tag, text, className = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

function cleanStr(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function createManualLeadId() {
  const ts = Date.now().toString(36);
  let rand = '';
  try {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    rand = Math.random().toString(36).slice(2, 12);
  }
  return `man_${ts}_${rand}`.slice(0, 128);
}

async function loadFirebaseConfig() {
  const response = await fetch('/firebase-applet-config.json', {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!response.ok) {
    throw new Error(`Unable to load Firebase configuration (${response.status}).`);
  }
  return response.json();
}

async function testConnection(db) {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      showBanner('Please check your internet or Firebase configuration.', 'error');
    }
  }
}

async function checkAdminAccess(user) {
  if (!user || !user.emailVerified) {
    return { allowed: false, isPrimary: false };
  }
  const email = (user.email || '').toLowerCase();
  if (email === PRIMARY_ADMIN_EMAIL.toLowerCase()) {
    return { allowed: true, isPrimary: true };
  }
  const adminPath = `admins/${user.uid}`;
  try {
    const snap = await getDoc(doc(state.db, 'admins', user.uid));
    return { allowed: snap.exists(), isPrimary: false };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, adminPath);
    return { allowed: false, isPrimary: false };
  }
}

async function loadLeads() {
  const btn = el('btn-refresh');
  if (btn) btn.disabled = true;
  try {
    const q = query(
      collection(state.db, 'leads'),
      orderBy('createdAt', 'desc'),
      limit(MAX_LEADS_FETCH)
    );
    const snap = await getDocs(q);
    state.leads = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const nowLabel = new Intl.DateTimeFormat('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date());
    el('last-refreshed').textContent = `Last updated at ${nowLabel} • Showing up to ${MAX_LEADS_FETCH} most recent leads`;
    renderDashboard();
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'leads');
    showBanner('Could not load leads from Firestore. Please refresh or check your permissions.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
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

async function updateLeadStatus(lead, newStatus, selectNode) {
  if (!lead || lead.status === newStatus) return;
  const previous = lead.status;
  if (selectNode) selectNode.disabled = true;
  const path = `leads/${lead.id}`;
  try {
    await updateDoc(doc(state.db, 'leads', lead.id), {
      status: newStatus,
      updatedAt: serverTimestamp(),
      updatedByUid: state.user.uid,
    });
    lead.status = newStatus;
    lead.updatedByUid = state.user.uid;
    if (selectNode) {
      selectNode.className = `status-select status-${newStatus}`;
    }
    updateKpis();
    showBanner(`Lead status updated to "${newStatus}".`, 'ok');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
    if (selectNode) {
      selectNode.value = previous;
      selectNode.className = `status-select status-${previous}`;
    }
    showBanner('Failed to update lead status. Please try again.', 'error');
  } finally {
    if (selectNode) selectNode.disabled = false;
  }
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

    // Date & Time
    const tdDate = document.createElement('td');
    tdDate.className = 'tabular';
    tdDate.appendChild(createTextEl('div', formatDate(lead.createdAt), 'lead-title'));
    if (lead.source) {
      tdDate.appendChild(createTextEl('div', lead.source, 'lead-sub'));
    }
    tr.appendChild(tdDate);

    // Channel Badge
    const tdChan = document.createElement('td');
    const safeType = CHANNEL_LABELS[lead.type] ? lead.type : 'contact';
    tdChan.appendChild(createTextEl('span', CHANNEL_LABELS[safeType], `badge badge-${safeType}`));
    tr.appendChild(tdChan);

    // Patient / Contact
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

    // Query & Page Source
    const tdQuery = document.createElement('td');
    const queryWrap = createTextEl('div', '', 'lead-query');
    if (lead.treatment || lead.subject) {
      queryWrap.appendChild(createTextEl('div', lead.treatment || lead.subject, 'lead-title'));
    }
    if (lead.preferredDate || lead.preferredTime) {
      const slot = [lead.preferredDate, lead.preferredTime].filter(Boolean).join(' • ');
      queryWrap.appendChild(createTextEl('div', `Slot: ${slot}`, 'lead-sub'));
    }
    if (lead.message) {
      queryWrap.appendChild(createTextEl('div', lead.message, 'lead-query-clamped'));
    }
    if (lead.pagePath) {
      queryWrap.appendChild(createTextEl('div', `Page: ${lead.pagePath}`, 'lead-sub'));
    }
    if (lead.adminNotes) {
      queryWrap.appendChild(createTextEl('div', `Note: ${lead.adminNotes}`, 'lead-sub'));
    }
    tdQuery.appendChild(queryWrap);
    tr.appendChild(tdQuery);

    // Status Dropdown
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

    // Actions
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

  const callLink = el('detail-call-link');
  const telHref = makeTelHref(lead.phone);
  if (telHref) {
    callLink.href = telHref;
    callLink.classList.remove('hidden');
  } else {
    callLink.classList.add('hidden');
  }

  const waLink = el('detail-wa-link');
  const waHref = makeWhatsappReplyHref(lead);
  if (waHref) {
    waLink.href = waHref;
    waLink.classList.remove('hidden');
  } else {
    waLink.classList.add('hidden');
  }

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
  const newStatus = el('detail-status').value;
  const newNotes = cleanStr(el('detail-notes').value, 2000);
  const saveBtn = el('detail-save-btn');
  saveBtn.disabled = true;
  setInlineError('detail-error', '');
  const path = `leads/${lead.id}`;
  try {
    await updateDoc(doc(state.db, 'leads', lead.id), {
      status: newStatus,
      adminNotes: newNotes,
      updatedAt: serverTimestamp(),
      updatedByUid: state.user.uid,
    });
    lead.status = newStatus;
    lead.adminNotes = newNotes;
    lead.updatedByUid = state.user.uid;
    renderDashboard();
    closeDetailModal();
    showBanner('Lead notes and status saved.', 'ok');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
    setInlineError('detail-error', 'Could not save changes. Please check your connection and try again.');
  } finally {
    saveBtn.disabled = false;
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
  setInlineError('detail-error', '');
  const path = `leads/${lead.id}`;
  try {
    await deleteDoc(doc(state.db, 'leads', lead.id));
    state.leads = state.leads.filter((item) => item.id !== lead.id);
    renderDashboard();
    closeDetailModal();
    showBanner('Lead deleted permanently.', 'info');
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
    setInlineError('detail-error', 'Could not delete lead. Please try again.');
    state.deleteArmedId = null;
    delBtn.textContent = 'Delete';
    delBtn.className = 'btn btn-sm btn-danger-outline';
  } finally {
    delBtn.disabled = false;
  }
}

function openManualModal() {
  el('manual-lead-form').reset();
  setInlineError('manual-error', '');
  el('modal-manual').classList.remove('hidden');
}

function closeManualModal() {
  el('modal-manual').classList.add('hidden');
}

async function submitManualLead(event) {
  event.preventDefault();
  setInlineError('manual-error', '');
  const name = cleanStr(el('manual-name').value, 120);
  const phone = cleanStr(el('manual-phone').value, 30);
  if (!name || !phone) {
    setInlineError('manual-error', 'Patient name and phone number are required.');
    return;
  }

  const submitBtn = el('manual-submit-btn');
  submitBtn.disabled = true;
  const id = createManualLeadId();
  const payload = {
    type: 'manual',
    status: el('manual-status').value,
    source: 'admin_manual',
    name,
    phone,
    branch: cleanStr(el('manual-branch').value, 160),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedByUid: state.user.uid,
  };
  const optional = {
    email: cleanStr(el('manual-email').value, 160),
    treatment: cleanStr(el('manual-treatment').value, 160),
    preferredDate: cleanStr(el('manual-date').value, 40),
    preferredTime: cleanStr(el('manual-time').value, 80),
    message: cleanStr(el('manual-message').value, 2000),
    adminNotes: cleanStr(el('manual-notes').value, 2000),
  };
  for (const [k, v] of Object.entries(optional)) {
    if (v) payload[k] = v;
  }

  const path = `leads/${id}`;
  try {
    await setDoc(doc(state.db, 'leads', id), payload);
    closeManualModal();
    showBanner('Manual lead added successfully.', 'ok');
    await loadLeads();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
    setInlineError('manual-error', 'Could not save manual lead. Please verify details and try again.');
  } finally {
    submitBtn.disabled = false;
  }
}

function escapeCsvCell(value) {
  let text = String(value ?? '').replace(/\r?\n/g, ' ');
  // Guard against spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCsv() {
  const rows = getFilteredLeads();
  if (!rows.length) {
    showBanner('No leads available to export for the current filter.', 'info');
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
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `naraina-dental-leads-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function openAdminsModal() {
  if (!state.isPrimaryAdmin) return;
  state.adminDeleteArmedUid = null;
  setInlineError('admins-error', '');
  el('modal-admins').classList.remove('hidden');
  await loadAdmins();
}

function closeAdminsModal() {
  state.adminDeleteArmedUid = null;
  el('modal-admins').classList.add('hidden');
}

async function loadAdmins() {
  const list = el('admins-list');
  list.replaceChildren(createTextEl('div', 'Loading admins...', 'lead-sub'));
  try {
    const snap = await getDocs(collection(state.db, 'admins'));
    state.admins = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
    renderAdminsList();
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'admins');
    setInlineError('admins-error', 'Could not load admin allowlist.');
    list.replaceChildren();
  }
}

function renderAdminsList() {
  const list = el('admins-list');
  list.replaceChildren();
  if (!state.admins.length) {
    list.appendChild(createTextEl('div', 'No additional staff admins added yet.', 'lead-sub'));
    return;
  }
  for (const admin of state.admins) {
    const row = createTextEl('div', '', 'admin-row');
    const info = document.createElement('div');
    info.appendChild(createTextEl('div', admin.email || 'Unknown email', 'lead-title'));
    info.appendChild(createTextEl('div', `UID: ${admin.uid}`, 'lead-sub'));
    row.appendChild(info);

    const rmBtn = createTextEl(
      'button',
      state.adminDeleteArmedUid === admin.uid ? 'Confirm Remove' : 'Remove',
      state.adminDeleteArmedUid === admin.uid ? 'btn btn-sm btn-danger' : 'btn btn-sm btn-danger-outline'
    );
    rmBtn.type = 'button';
    rmBtn.addEventListener('click', () => removeAdmin(admin.uid));
    row.appendChild(rmBtn);
    list.appendChild(row);
  }
}

async function addAdmin(event) {
  event.preventDefault();
  setInlineError('admins-error', '');
  const uid = cleanStr(el('admin-uid-input').value, 128);
  const email = cleanStr(el('admin-email-input').value, 160).toLowerCase();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
    setInlineError('admins-error', 'Please enter a valid Firebase UID (letters, numbers, _ or -).');
    return;
  }
  if (!email || !email.includes('@')) {
    setInlineError('admins-error', 'Please enter a valid Google email address.');
    return;
  }
  const btn = el('admin-add-btn');
  btn.disabled = true;
  const path = `admins/${uid}`;
  try {
    await setDoc(doc(state.db, 'admins', uid), {
      email,
      role: 'admin',
      addedByUid: state.user.uid,
      createdAt: serverTimestamp(),
    });
    el('admin-add-form').reset();
    await loadAdmins();
    showBanner(`Granted admin access to ${email}.`, 'ok');
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
    setInlineError('admins-error', 'Could not grant admin access. Check UID and try again.');
  } finally {
    btn.disabled = false;
  }
}

async function removeAdmin(uid) {
  if (state.adminDeleteArmedUid !== uid) {
    state.adminDeleteArmedUid = uid;
    renderAdminsList();
    return;
  }
  setInlineError('admins-error', '');
  const path = `admins/${uid}`;
  try {
    await deleteDoc(doc(state.db, 'admins', uid));
    state.adminDeleteArmedUid = null;
    await loadAdmins();
    showBanner('Removed staff admin access.', 'info');
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
    setInlineError('admins-error', 'Could not remove admin access.');
  }
}

function openPasswordModal() {
  el('set-password-form').reset();
  setInlineError('pwd-error', '');
  setInlineInfo('pwd-info', '');
  el('new-password-input').type = 'password';
  el('btn-toggle-new-pwd').textContent = 'Show';
  el('pwd-modal-title').textContent = userHasPasswordProvider(state.user)
    ? 'Change Admin Password'
    : 'Set Admin Password';
  el('modal-password').classList.remove('hidden');
}

function closePasswordModal() {
  el('modal-password').classList.add('hidden');
}

async function saveAdminPassword(event) {
  event.preventDefault();
  setInlineError('pwd-error', '');
  setInlineInfo('pwd-info', '');
  const newPwd = el('new-password-input').value;
  const confirmPwd = el('confirm-password-input').value;
  if (!newPwd || newPwd.length < 8) {
    setInlineError('pwd-error', 'Password kam se kam 8 characters ka hona chahiye.');
    return;
  }
  if (newPwd !== confirmPwd) {
    setInlineError('pwd-error', 'Dono password match nahi kar rahe.');
    return;
  }
  const btn = el('pwd-save-btn');
  btn.disabled = true;
  const user = state.auth.currentUser;
  const hasPassword = userHasPasswordProvider(user);

  const applyPassword = async () => {
    if (hasPassword) {
      await updatePassword(user, newPwd);
    } else {
      const cred = EmailAuthProvider.credential(user.email, newPwd);
      await linkWithCredential(user, cred);
    }
  };

  try {
    await applyPassword();
    refreshPasswordButtonLabel(state.auth.currentUser);
    closePasswordModal();
    showBanner('Admin password saved! Ab aap /admin par sirf password daal kar login kar sakte hain.', 'ok');
  } catch (error) {
    if (error?.code === 'auth/requires-recent-login') {
      try {
        await reauthenticateWithPopup(user, state.provider);
        await applyPassword();
        refreshPasswordButtonLabel(state.auth.currentUser);
        closePasswordModal();
        showBanner('Admin password saved! Ab aap /admin par sirf password daal kar login kar sakte hain.', 'ok');
        return;
      } catch (reauthErr) {
        setInlineError('pwd-error', explainPasswordAuthError(reauthErr));
        return;
      }
    }
    if (error?.code === 'auth/provider-already-linked') {
      try {
        await updatePassword(user, newPwd);
        closePasswordModal();
        showBanner('Admin password updated successfully.', 'ok');
        return;
      } catch (updErr) {
        setInlineError('pwd-error', explainPasswordAuthError(updErr));
        return;
      }
    }
    setInlineError('pwd-error', explainPasswordAuthError(error));
  } finally {
    btn.disabled = false;
  }
}

function wireEvents() {
  el('btn-toggle-login-pwd').addEventListener('click', () => {
    togglePasswordInput('login-password', 'btn-toggle-login-pwd');
  });

  el('btn-toggle-new-pwd').addEventListener('click', () => {
    togglePasswordInput('new-password-input', 'btn-toggle-new-pwd');
  });

  el('password-login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    setInlineError('login-error', '');
    setInlineInfo('login-info', '');
    const password = el('login-password').value;
    if (!password) {
      setInlineError('login-error', 'Kripya apna password dalein.');
      return;
    }
    const btn = el('btn-password-signin');
    btn.disabled = true;
    try {
      await signInWithEmailAndPassword(state.auth, PRIMARY_ADMIN_EMAIL, password);
      el('login-password').value = '';
    } catch (error) {
      setInlineError('login-error', explainPasswordAuthError(error));
    } finally {
      btn.disabled = false;
    }
  });

  el('btn-forgot-pwd').addEventListener('click', async () => {
    setInlineError('login-error', '');
    setInlineInfo('login-info', '');
    const btn = el('btn-forgot-pwd');
    btn.disabled = true;
    try {
      await sendPasswordResetEmail(state.auth, PRIMARY_ADMIN_EMAIL);
      setInlineInfo(
        'login-info',
        `Password reset link ${PRIMARY_ADMIN_EMAIL} par bhej diya gaya hai. Inbox aur Spam folder check karein.`
      );
    } catch (error) {
      setInlineError('login-error', explainPasswordAuthError(error));
    } finally {
      btn.disabled = false;
    }
  });

  el('btn-google-signin').addEventListener('click', async () => {
    setInlineError('login-error', '');
    setInlineInfo('login-info', '');
    const btn = el('btn-google-signin');
    btn.disabled = true;
    try {
      await signInWithPopup(state.auth, state.provider);
    } catch (error) {
      const code = error?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        // User dismissed popup cleanly
      } else if (code === 'auth/unauthorized-domain') {
        setInlineError(
          'login-error',
          `This domain (${window.location.hostname}) is not yet added to Firebase Authorized Domains.`
        );
      } else {
        setInlineError('login-error', 'Google sign-in failed. Please allow popups and try again.');
      }
    } finally {
      btn.disabled = false;
    }
  });

  el('btn-send-verify').addEventListener('click', async () => {
    const user = state.auth.currentUser;
    if (!user) return;
    const btn = el('btn-send-verify');
    btn.disabled = true;
    try {
      await sendEmailVerification(user);
      setInlineInfo(
        'denied-verify-feedback',
        `Verification link ${user.email} par bhej diya gaya hai. Verify karke sign out aur dobara login karein.`
      );
    } catch {
      setInlineError('denied-verify-feedback', 'Verification email send nahi ho paya. Thodi der baad try karein.');
    } finally {
      btn.disabled = false;
    }
  });

  const doSignOut = async () => {
    hideBanner();
    state.leads = [];
    state.admins = [];
    state.user = null;
    state.isPrimaryAdmin = false;
    await signOut(state.auth);
  };
  el('btn-signout').addEventListener('click', doSignOut);
  el('btn-denied-signout').addEventListener('click', doSignOut);

  el('status-banner-close').addEventListener('click', hideBanner);
  el('btn-refresh').addEventListener('click', () => loadLeads());
  el('btn-export-csv').addEventListener('click', exportCsv);
  el('btn-add-lead').addEventListener('click', openManualModal);
  el('btn-set-password').addEventListener('click', openPasswordModal);
  el('btn-manage-admins').addEventListener('click', openAdminsModal);

  // Filter controls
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
  el('manual-close-x').addEventListener('click', closeManualModal);
  el('manual-cancel-btn').addEventListener('click', closeManualModal);
  el('manual-lead-form').addEventListener('submit', submitManualLead);
  el('modal-manual').addEventListener('click', (e) => {
    if (e.target === el('modal-manual')) closeManualModal();
  });

  // Admins modal
  el('admins-close-x').addEventListener('click', closeAdminsModal);
  el('admins-done-btn').addEventListener('click', closeAdminsModal);
  el('admin-add-form').addEventListener('submit', addAdmin);
  el('modal-admins').addEventListener('click', (e) => {
    if (e.target === el('modal-admins')) closeAdminsModal();
  });

  // Password modal
  el('pwd-close-x').addEventListener('click', closePasswordModal);
  el('pwd-cancel-btn').addEventListener('click', closePasswordModal);
  el('set-password-form').addEventListener('submit', saveAdminPassword);
  el('modal-password').addEventListener('click', (e) => {
    if (e.target === el('modal-password')) closePasswordModal();
  });
}

async function bootstrap() {
  wireEvents();
  try {
    const cfg = await loadFirebaseConfig();
    const app = getApps().length ? getApp() : initializeApp(cfg);
    state.auth = getAuth(app);
    state.db = cfg.firestoreDatabaseId ? getFirestore(app, cfg.firestoreDatabaseId) : getFirestore(app);
    state.provider = new GoogleAuthProvider();
    state.provider.setCustomParameters({ prompt: 'select_account' });

    void testConnection(state.db);

    onAuthStateChanged(state.auth, async (user) => {
      if (!user) {
        state.user = null;
        state.isPrimaryAdmin = false;
        showView('view-login');
        return;
      }
      showView('view-loading');
      const { allowed, isPrimary } = await checkAdminAccess(user);
      if (!allowed) {
        el('denied-email').textContent = user.email || 'Unknown email';
        el('denied-verified').textContent = user.emailVerified ? 'Yes' : 'No';
        el('denied-uid').textContent = user.uid || '-';
        setInlineInfo('denied-verify-feedback', '');
        const needsVerify =
          !user.emailVerified &&
          (user.email || '').toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase();
        el('btn-send-verify').classList.toggle('hidden', !needsVerify);
        el('denied-message').textContent = needsVerify
          ? 'Email verify karna baaki hai. Verification link bhej kar confirm karein aur phir login karein.'
          : 'Your account is not authorized to view clinic patient leads.';
        showView('view-denied');
        return;
      }
      state.user = user;
      state.isPrimaryAdmin = isPrimary;
      el('user-email-chip').textContent = user.email || '';
      el('btn-set-password').classList.toggle('hidden', !isPrimary);
      refreshPasswordButtonLabel(user);
      el('btn-manage-admins').classList.toggle('hidden', !isPrimary);
      showView('view-app');
      await loadLeads();
    });
  } catch (error) {
    console.error('Admin bootstrap failed:', error);
    setInlineError('login-error', 'Could not initialize Firebase backend. Please reload the page.');
    showView('view-login');
  }
}

void bootstrap();
