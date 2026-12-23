/**
 * Public lead-capture module for Dr. Archana Sharma – Naraina Dental Centre.
 * Uses Firebase v11.4.0 CDN ESM (zero-build) to persist website enquiries
 * (appointment form, contact form, WhatsApp clicks, phone clicks) into Firestore.
 */
import { initializeApp, getApps, getApp } from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-app.js';
import {
  getFirestore,
  doc,
  setDoc,
  getDocFromServer,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.4.0/firebase-firestore.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

let initPromise = null;
let dbInstance = null;
let authInstanceRef = null;
const recentClicks = new Map();

export function setAuthRef(auth) {
  authInstanceRef = auth;
}

export function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: authInstanceRef?.currentUser?.uid ?? null,
      email: authInstanceRef?.currentUser?.email ?? null,
      emailVerified: authInstanceRef?.currentUser?.emailVerified ?? false,
      isAnonymous: authInstanceRef?.currentUser?.isAnonymous ?? false,
      tenantId: authInstanceRef?.currentUser?.tenantId ?? null,
      providerInfo: (authInstanceRef?.currentUser?.providerData || []).map((provider) => ({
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

async function loadFirebaseConfig() {
  const response = await fetch('/firebase-applet-config.json', {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  if (!response.ok) {
    throw new Error(`Failed to load Firebase config (${response.status})`);
  }
  return response.json();
}

export async function ensureFirestore() {
  if (dbInstance) return dbInstance;
  if (!initPromise) {
    initPromise = (async () => {
      const cfg = await loadFirebaseConfig();
      const app = getApps().length ? getApp() : initializeApp(cfg);
      const db = cfg.firestoreDatabaseId ? getFirestore(app, cfg.firestoreDatabaseId) : getFirestore(app);
      dbInstance = db;
      if (typeof window !== 'undefined') {
        void testConnection(db);
      }
      return db;
    })().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function testConnection(db) {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    // Permission-denied is expected on the default-deny test path and confirms live connectivity.
  }
}

function cleanStr(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function createLeadId(prefix = 'lead') {
  const safePrefix = String(prefix).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'lead';
  const ts = Date.now().toString(36);
  let rand = '';
  try {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    rand = Math.random().toString(36).slice(2, 12);
  }
  return `${safePrefix}_${ts}_${rand}`.slice(0, 128);
}

function getPageContext() {
  if (typeof window === 'undefined') {
    return { pagePath: '/', pageTitle: '', referrer: '' };
  }
  return {
    pagePath: cleanStr(window.location.pathname || '/', 240),
    pageTitle: cleanStr(typeof document !== 'undefined' ? document.title : '', 200),
    referrer: cleanStr(typeof document !== 'undefined' ? document.referrer : '', 400),
  };
}

function compactOptionalFields(fields) {
  const result = {};
  for (const [key, val] of Object.entries(fields)) {
    if (typeof val === 'string' && val.length > 0) {
      result[key] = val;
    }
  }
  return result;
}

async function writeLead(id, payload) {
  const db = await ensureFirestore();
  const path = `leads/${id}`;
  try {
    await setDoc(doc(db, 'leads', id), payload);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
    return false;
  }
}

export async function saveAppointmentLead(input) {
  if (!input || typeof input !== 'object') {
    return {
      ok: false,
      code: 'BACKEND_NOT_CONFIGURED',
      message: 'Your appointment details are ready below to send directly via WhatsApp.',
    };
  }
  // Respect silent honeypot field
  if (typeof input.website === 'string' && input.website.trim().length > 0) {
    return { ok: true, enquiryId: 'ignored' };
  }

  const id = createLeadId('apt');
  const ctx = getPageContext();
  const payload = {
    type: 'appointment',
    status: 'new',
    source: 'appointment_form',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...compactOptionalFields({
      name: cleanStr(input.fullName || input.name, 120),
      phone: cleanStr(input.phone, 30),
      email: cleanStr(input.email, 160),
      branch: cleanStr(input.branch, 160),
      treatment: cleanStr(input.treatment, 160),
      preferredDate: cleanStr(input.preferredDate, 40),
      preferredTime: cleanStr(input.preferredTime, 80),
      message: cleanStr(input.message, 2000),
      pagePath: ctx.pagePath,
      pageTitle: ctx.pageTitle,
      referrer: ctx.referrer,
    }),
  };

  try {
    const ok = await writeLead(id, payload);
    if (ok) {
      return {
        ok: true,
        enquiryId: id,
        message: 'Your appointment request has been received. The clinic will contact you to confirm availability.',
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `leads/${id}`);
  }

  return {
    ok: false,
    code: 'BACKEND_NOT_CONFIGURED',
    message: 'Your appointment details are ready below to send directly via WhatsApp.',
  };
}

export async function saveContactLead(input) {
  if (!input || typeof input !== 'object') {
    return {
      ok: false,
      code: 'BACKEND_NOT_CONFIGURED',
      message: 'Your message is ready below to send directly via WhatsApp.',
    };
  }
  // Respect silent honeypot field
  if (typeof input.website === 'string' && input.website.trim().length > 0) {
    return { ok: true, enquiryId: 'ignored' };
  }

  const id = createLeadId('cnt');
  const ctx = getPageContext();
  const payload = {
    type: 'contact',
    status: 'new',
    source: 'contact_form',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...compactOptionalFields({
      name: cleanStr(input.name, 120),
      phone: cleanStr(input.phone, 30),
      email: cleanStr(input.email, 160),
      subject: cleanStr(input.subject, 160),
      message: cleanStr(input.message, 2000),
      pagePath: ctx.pagePath,
      pageTitle: ctx.pageTitle,
      referrer: ctx.referrer,
    }),
  };

  try {
    const ok = await writeLead(id, payload);
    if (ok) {
      return {
        ok: true,
        enquiryId: id,
        message: 'Your message has been received. The clinic team will follow up shortly.',
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `leads/${id}`);
  }

  return {
    ok: false,
    code: 'BACKEND_NOT_CONFIGURED',
    message: 'Your message is ready below to send directly via WhatsApp.',
  };
}

export async function trackInteractionLead(eventType, details = {}) {
  if (eventType !== 'whatsapp_click' && eventType !== 'phone_click') return false;

  const ctx = getPageContext();
  const source = cleanStr(details?.source || 'website', 120) || 'website';
  const treatment = cleanStr(details?.treatment || '', 160);
  const message = cleanStr(details?.message || '', 2000);
  const branch = cleanStr(details?.branch || '', 160);
  const dedupeKey = `${eventType}|${source}|${ctx.pagePath}|${treatment}|${message.slice(0, 80)}`;
  const now = Date.now();
  const lastAt = recentClicks.get(dedupeKey) || 0;
  if (now - lastAt < 2000) return false;
  recentClicks.set(dedupeKey, now);

  const id = createLeadId(eventType === 'whatsapp_click' ? 'wa' : 'ph');
  const defaultMsg =
    eventType === 'whatsapp_click'
      ? 'Clicked WhatsApp button on website'
      : 'Clicked Call Clinic button on website';

  const payload = {
    type: eventType,
    status: 'new',
    source,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...compactOptionalFields({
      treatment,
      branch,
      message: message || defaultMsg,
      pagePath: ctx.pagePath,
      pageTitle: ctx.pageTitle,
      referrer: ctx.referrer,
    }),
  };

  try {
    return await writeLead(id, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `leads/${id}`);
    return false;
  }
}

if (typeof window !== 'undefined') {
  window.__ndcLeads = {
    saveAppointmentLead,
    saveContactLead,
    trackInteractionLead,
  };
  // Warm up connection in background so click/form capture is snappy
  if (!window.location.pathname.startsWith('/admin')) {
    ensureFirestore().catch(() => {});
  }
}
