/**
 * Cloudflare Worker entry point for Dr. Archana Sharma – Naraina Dental Centre.
 * Serves all static HTML/assets via env.ASSETS and handles zero-Firebase lead capture
 * and password-only /admin API routes via env.LEADS_KV + env.ADMIN_PASSWORD.
 */

const LEADS_KEY = 'ndc_leads_v1';
const AUTH_KEY = 'ndc_admin_auth_v1';
const SESSION_KEY_KV = 'ndc_session_key_v1';
const MAX_STORED_LEADS = 1000;
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const ALLOWED_STATUSES = new Set(['new', 'contacted', 'booked', 'closed']);

const BLOCKED_PATHS = new Set([
  '/server.js',
  '/worker.js',
  '/package.json',
  '/package-lock.json',
  '/bun.lock',
  '/metadata.json',
  '/wrangler.jsonc',
  '/.assetsignore',
  '/.env',
  '/.env.example',
  '/_headers',
  '/dr-archana-sharma-cloudflare-pages.zip',
  '/firebase-applet-config.json',
  '/firebase-blueprint.json',
  '/firestore.rules',
  '/security_spec.md',
  '/firestore.rules.test.ts',
  '/eslint.config.js',
]);

const textEncoder = new TextEncoder();
let ephemeralSecret = '';

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...extraHeaders,
    },
  });
}

function cleanStr(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toBase64Url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function createId(prefix) {
  const rand = new Uint8Array(5);
  crypto.getRandomValues(rand);
  return `${prefix}_${Date.now().toString(36)}_${bytesToHex(rand)}`.slice(0, 80);
}

function isValidLeadId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function buildLeadObject(fields) {
  const nowIso = new Date().toISOString();
  return {
    id: fields.id,
    type: fields.type,
    status: ALLOWED_STATUSES.has(fields.status) ? fields.status : 'new',
    source: cleanStr(fields.source, 120) || 'website',
    name: cleanStr(fields.name, 120),
    phone: cleanStr(fields.phone, 30),
    email: cleanStr(fields.email, 160),
    subject: cleanStr(fields.subject, 160),
    branch: cleanStr(fields.branch, 160),
    treatment: cleanStr(fields.treatment, 160),
    preferredDate: cleanStr(fields.preferredDate, 40),
    preferredTime: cleanStr(fields.preferredTime, 80),
    message: cleanStr(fields.message, 2000),
    pagePath: cleanStr(fields.pagePath, 240),
    pageTitle: cleanStr(fields.pageTitle, 200),
    referrer: cleanStr(fields.referrer, 400),
    adminNotes: cleanStr(fields.adminNotes, 2000),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function getEnvAdminPassword(env) {
  return typeof env.ADMIN_PASSWORD === 'string' && env.ADMIN_PASSWORD.trim().length > 0
    ? env.ADMIN_PASSWORD.trim()
    : '';
}

async function getKvLeads(env) {
  if (!env.LEADS_KV) return [];
  const data = await env.LEADS_KV.get(LEADS_KEY, 'json');
  return Array.isArray(data) ? data : [];
}

async function saveKvLeads(env, leads) {
  await env.LEADS_KV.put(LEADS_KEY, JSON.stringify(leads.slice(0, MAX_STORED_LEADS)));
}

async function getKvAuth(env) {
  if (!env.LEADS_KV) return null;
  const data = await env.LEADS_KV.get(AUTH_KEY, 'json');
  return data && typeof data.salt === 'string' && typeof data.hash === 'string' ? data : null;
}

async function hashPasswordPbkdf2(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return { salt: bytesToHex(salt), hash: bytesToHex(new Uint8Array(bits)), updatedAt: new Date().toISOString() };
}

async function verifyPasswordPbkdf2(password, saved) {
  if (!saved?.salt || !saved?.hash) return false;
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: hexToBytes(saved.salt), iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return timingSafeEqualBytes(new Uint8Array(bits), hexToBytes(saved.hash));
}

async function verifyEnvPassword(input, expected) {
  const a = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(input)));
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', textEncoder.encode(expected)));
  return timingSafeEqualBytes(a, b);
}

async function getSessionSecret(env) {
  if (typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.trim()) {
    return env.SESSION_SECRET.trim();
  }
  if (env.LEADS_KV) {
    const existing = await env.LEADS_KV.get(SESSION_KEY_KV, 'text');
    if (existing) return existing;
    const rand = new Uint8Array(32);
    crypto.getRandomValues(rand);
    const created = bytesToHex(rand);
    await env.LEADS_KV.put(SESSION_KEY_KV, created);
    return created;
  }
  if (!ephemeralSecret) {
    const rand = new Uint8Array(32);
    crypto.getRandomValues(rand);
    ephemeralSecret = bytesToHex(rand);
  }
  return ephemeralSecret;
}

async function signToken(env) {
  const secret = await getSessionSecret(env);
  const nonce = new Uint8Array(8);
  crypto.getRandomValues(nonce);
  const payload = toBase64Url(
    textEncoder.encode(JSON.stringify({ role: 'admin', exp: Date.now() + TOKEN_TTL_MS, nonce: bytesToHex(nonce) }))
  );
  const key = await crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload)));
  return `${payload}.${toBase64Url(sig)}`;
}

async function verifyToken(env, token) {
  if (typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sigStr = token.slice(dot + 1);
  try {
    const secret = await getSessionSecret(env);
    const key = await crypto.subtle.importKey('raw', textEncoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const expectedSig = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(payload)));
    if (!timingSafeEqualBytes(fromBase64Url(sigStr), expectedSig)) return false;
    const parsed = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
    return parsed?.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

async function requireAuth(request, env) {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !(await verifyToken(env, match[1]))) {
    return false;
  }
  return true;
}

async function readJsonBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return null;
  }
}

async function handleApi(request, env, pathname) {
  const method = request.method.toUpperCase();

  if (pathname === '/api/backend-status' && method === 'GET') {
    return json({
      configured: Boolean(env.LEADS_KV),
      firestoreConfigured: false,
      firebaseAuthConfigured: false,
      whatsappConfigured: true,
      missingItems: env.LEADS_KV ? [] : ['LEADS_KV binding'],
    });
  }

  if (pathname === '/api/appointments' && method === 'POST') {
    if (!env.LEADS_KV) {
      return json({
        ok: false,
        code: 'BACKEND_NOT_CONFIGURED',
        message: 'Your appointment details are ready below to send directly via WhatsApp.',
      });
    }
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, message: 'Invalid JSON body.' }, 400);
    if (typeof body.website === 'string' && body.website.trim().length > 0) {
      return json({ ok: true, enquiryId: 'ignored' });
    }
    const name = cleanStr(body.fullName || body.name, 120);
    const phone = cleanStr(body.phone, 30);
    if (!name || !phone) {
      return json({ ok: false, code: 'VALIDATION_ERROR', message: 'Patient name and phone number are required.' }, 400);
    }
    const lead = buildLeadObject({
      id: createId('apt'),
      type: 'appointment',
      status: 'new',
      source: 'appointment_form',
      name,
      phone,
      email: body.email,
      branch: body.branch,
      treatment: body.treatment,
      preferredDate: body.preferredDate,
      preferredTime: body.preferredTime,
      message: body.message,
      pagePath: body.pagePath,
      pageTitle: body.pageTitle,
      referrer: body.referrer,
    });
    const leads = await getKvLeads(env);
    leads.unshift(lead);
    await saveKvLeads(env, leads);
    return json({
      ok: true,
      enquiryId: lead.id,
      message: 'Your appointment request has been received. The clinic will contact you to confirm availability.',
    });
  }

  if (pathname === '/api/contact' && method === 'POST') {
    if (!env.LEADS_KV) {
      return json({
        ok: false,
        code: 'BACKEND_NOT_CONFIGURED',
        message: 'Your message is ready below to send directly via WhatsApp.',
      });
    }
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false, message: 'Invalid JSON body.' }, 400);
    if (typeof body.website === 'string' && body.website.trim().length > 0) {
      return json({ ok: true, enquiryId: 'ignored' });
    }
    const name = cleanStr(body.name, 120);
    const phone = cleanStr(body.phone, 30);
    if (!name || !phone) {
      return json({ ok: false, code: 'VALIDATION_ERROR', message: 'Name and phone number are required.' }, 400);
    }
    const lead = buildLeadObject({
      id: createId('cnt'),
      type: 'contact',
      status: 'new',
      source: 'contact_form',
      name,
      phone,
      email: body.email,
      subject: body.subject,
      message: body.message,
      pagePath: body.pagePath,
      pageTitle: body.pageTitle,
      referrer: body.referrer,
    });
    const leads = await getKvLeads(env);
    leads.unshift(lead);
    await saveKvLeads(env, leads);
    return json({
      ok: true,
      enquiryId: lead.id,
      message: 'Your message has been received. The clinic team will follow up shortly.',
    });
  }

  if (pathname === '/api/leads/interaction' && method === 'POST') {
    if (!env.LEADS_KV) return json({ ok: false, code: 'BACKEND_NOT_CONFIGURED' });
    const body = await readJsonBody(request);
    if (!body) return json({ ok: false }, 400);
    const eventType = body.type;
    if (eventType !== 'whatsapp_click' && eventType !== 'phone_click') {
      return json({ ok: false, message: 'Invalid interaction type.' }, 400);
    }
    const defaultMsg =
      eventType === 'whatsapp_click'
        ? 'Clicked WhatsApp button on website'
        : 'Clicked Call Clinic button on website';
    const lead = buildLeadObject({
      id: createId(eventType === 'whatsapp_click' ? 'wa' : 'ph'),
      type: eventType,
      status: 'new',
      source: body.source || 'website',
      branch: body.branch,
      treatment: body.treatment,
      message: cleanStr(body.message, 2000) || defaultMsg,
      pagePath: body.pagePath,
      pageTitle: body.pageTitle,
      referrer: body.referrer,
    });
    const leads = await getKvLeads(env);
    leads.unshift(lead);
    await saveKvLeads(env, leads);
    return json({ ok: true, id: lead.id });
  }

  if (pathname === '/api/admin/status' && method === 'GET') {
    const envPwd = getEnvAdminPassword(env);
    const savedAuth = await getKvAuth(env);
    return json({
      ok: true,
      configured: Boolean(envPwd || savedAuth),
      envManaged: Boolean(envPwd),
      storageReady: Boolean(env.LEADS_KV),
      mode: 'cloudflare',
    });
  }

  if (pathname === '/api/admin/setup' && method === 'POST') {
    const envPwd = getEnvAdminPassword(env);
    if (!env.LEADS_KV) {
      return json({
        ok: false,
        message: 'Cloudflare KV binding "LEADS_KV" abhi add nahi hua hai. Worker Settings → Bindings mein LEADS_KV add karein.',
      }, 503);
    }
    if (envPwd || (await getKvAuth(env))) {
      return json({ ok: false, message: 'Admin password already configured. Please log in.' }, 409);
    }
    const body = await readJsonBody(request);
    const password = typeof body?.password === 'string' ? body.password.trim() : '';
    if (password.length < 6 || password.length > 128) {
      return json({ ok: false, message: 'Password must be between 6 and 128 characters.' }, 400);
    }
    await env.LEADS_KV.put(AUTH_KEY, JSON.stringify(await hashPasswordPbkdf2(password)));
    return json({ ok: true, token: await signToken(env), envManaged: false });
  }

  if (pathname === '/api/admin/login' && method === 'POST') {
    const envPwd = getEnvAdminPassword(env);
    const savedAuth = await getKvAuth(env);
    if (!envPwd && !savedAuth) {
      return json({ ok: false, code: 'SETUP_REQUIRED', message: 'Admin password is not set yet.' }, 409);
    }
    const body = await readJsonBody(request);
    const password = typeof body?.password === 'string' ? body.password.trim() : '';
    const valid = envPwd
      ? await verifyEnvPassword(password, envPwd)
      : await verifyPasswordPbkdf2(password, savedAuth);
    if (!valid) {
      return json({ ok: false, message: 'Galat password. Kripya sahi password daal kar dobara try karein.' }, 401);
    }
    return json({ ok: true, token: await signToken(env), envManaged: Boolean(envPwd) });
  }

  if (pathname === '/api/admin/logout' && method === 'POST') {
    return json({ ok: true });
  }

  if (pathname === '/api/admin/password' && method === 'POST') {
    if (!(await requireAuth(request, env))) return json({ ok: false, message: 'Unauthorized.' }, 401);
    if (getEnvAdminPassword(env)) {
      return json({ ok: false, message: 'Password Cloudflare secret ADMIN_PASSWORD se managed hai.' }, 400);
    }
    if (!env.LEADS_KV) return json({ ok: false, message: 'LEADS_KV binding missing.' }, 503);
    const body = await readJsonBody(request);
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword.trim() : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword.trim() : '';
    const savedAuth = await getKvAuth(env);
    if (!(await verifyPasswordPbkdf2(currentPassword, savedAuth))) {
      return json({ ok: false, message: 'Current password galat hai.' }, 401);
    }
    if (newPassword.length < 6 || newPassword.length > 128) {
      return json({ ok: false, message: 'New password must be between 6 and 128 characters.' }, 400);
    }
    await env.LEADS_KV.put(AUTH_KEY, JSON.stringify(await hashPasswordPbkdf2(newPassword)));
    return json({ ok: true, message: 'Admin password updated.' });
  }

  if (pathname === '/api/admin/leads' && method === 'GET') {
    if (!(await requireAuth(request, env))) return json({ ok: false, message: 'Unauthorized.' }, 401);
    const leads = await getKvLeads(env);
    return json({ ok: true, leads });
  }

  if (pathname === '/api/admin/leads' && method === 'POST') {
    if (!(await requireAuth(request, env))) return json({ ok: false, message: 'Unauthorized.' }, 401);
    if (!env.LEADS_KV) return json({ ok: false, message: 'LEADS_KV binding missing.' }, 503);
    const body = await readJsonBody(request);
    const name = cleanStr(body?.name, 120);
    const phone = cleanStr(body?.phone, 30);
    if (!name || !phone) return json({ ok: false, message: 'Patient name and phone number are required.' }, 400);
    const lead = buildLeadObject({
      id: createId('man'),
      type: 'manual',
      status: body.status,
      source: 'admin_manual',
      name,
      phone,
      email: body.email,
      branch: body.branch,
      treatment: body.treatment,
      preferredDate: body.preferredDate,
      preferredTime: body.preferredTime,
      message: body.message,
      adminNotes: body.adminNotes,
    });
    const leads = await getKvLeads(env);
    leads.unshift(lead);
    await saveKvLeads(env, leads);
    return json({ ok: true, lead }, 201);
  }

  if (pathname.startsWith('/api/admin/leads/')) {
    if (!(await requireAuth(request, env))) return json({ ok: false, message: 'Unauthorized.' }, 401);
    if (!env.LEADS_KV) return json({ ok: false, message: 'LEADS_KV binding missing.' }, 503);
    const id = pathname.slice('/api/admin/leads/'.length);
    if (!isValidLeadId(id)) return json({ ok: false, message: 'Invalid lead ID.' }, 400);
    const leads = await getKvLeads(env);

    if (method === 'PATCH') {
      const index = leads.findIndex((item) => item.id === id);
      if (index === -1) return json({ ok: false, message: 'Lead not found.' }, 404);
      const body = await readJsonBody(request);
      if (!body) return json({ ok: false, message: 'Invalid JSON body.' }, 400);
      const updated = { ...leads[index], updatedAt: new Date().toISOString() };
      if (typeof body.status === 'string') {
        if (!ALLOWED_STATUSES.has(body.status)) return json({ ok: false, message: 'Invalid status value.' }, 400);
        updated.status = body.status;
      }
      if (typeof body.adminNotes === 'string') updated.adminNotes = cleanStr(body.adminNotes, 2000);
      if (typeof body.name === 'string') updated.name = cleanStr(body.name, 120);
      if (typeof body.phone === 'string') updated.phone = cleanStr(body.phone, 30);
      if (typeof body.branch === 'string') updated.branch = cleanStr(body.branch, 160);
      if (typeof body.treatment === 'string') updated.treatment = cleanStr(body.treatment, 160);
      if (typeof body.message === 'string') updated.message = cleanStr(body.message, 2000);
      leads[index] = updated;
      await saveKvLeads(env, leads);
      return json({ ok: true, lead: updated });
    }

    if (method === 'DELETE') {
      const next = leads.filter((item) => item.id !== id);
      if (next.length === leads.length) return json({ ok: false, message: 'Lead not found.' }, 404);
      await saveKvLeads(env, next);
      return json({ ok: true });
    }
  }

  return json({ ok: false, message: 'Not found.' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (BLOCKED_PATHS.has(pathname) || pathname.startsWith('/.data')) {
      return new Response('Not Found', { status: 404 });
    }

    if (pathname.startsWith('/api/')) {
      return handleApi(request, env, pathname);
    }

    const assetResponse = await env.ASSETS.fetch(request);
    if (pathname === '/admin' || pathname.startsWith('/admin/')) {
      const headers = new Headers(assetResponse.headers);
      headers.set('X-Robots-Tag', 'noindex, nofollow');
      headers.set('Cache-Control', 'no-store');
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    }
    return assetResponse;
  },
};
