import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

// ---------- Security Headers ----------
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// ---------- Server-Side Storage (.data/ is never exposed publicly) ----------
const DATA_DIR = path.join(__dirname, '.data');
const LEADS_FILE = path.join(DATA_DIR, 'leads.json');
const AUTH_FILE = path.join(DATA_DIR, 'admin-auth.json');
const MAX_STORED_LEADS = 1000;

// In-memory signing secret fallback (overridden by SESSION_SECRET if supplied in runtime env)
const TOKEN_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

const ALLOWED_TYPES = new Set(['contact', 'appointment', 'whatsapp_click', 'phone_click', 'manual']);
const ALLOWED_STATUSES = new Set(['new', 'contacted', 'booked', 'closed']);

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, value) {
  ensureDataDir();
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

function getLeads() {
  const data = readJsonSafe(LEADS_FILE, []);
  return Array.isArray(data) ? data : [];
}

function saveLeads(leads) {
  const trimmed = leads.slice(0, MAX_STORED_LEADS);
  writeJsonAtomic(LEADS_FILE, trimmed);
  return trimmed;
}

function getEnvAdminPassword() {
  const value = process.env.ADMIN_PASSWORD;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';
}

function getSavedAuth() {
  const data = readJsonSafe(AUTH_FILE, null);
  if (data && typeof data.salt === 'string' && typeof data.hash === 'string') {
    return data;
  }
  return null;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash, updatedAt: new Date().toISOString() };
}

function verifyPasswordHash(password, saved) {
  if (!saved || typeof saved.salt !== 'string' || typeof saved.hash !== 'string') return false;
  const candidate = crypto.scryptSync(password, saved.salt, 64);
  const expected = Buffer.from(saved.hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

function verifyConstantTimeString(input, expected) {
  const a = crypto.createHash('sha256').update(String(input)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

function isAdminConfigured() {
  return Boolean(getEnvAdminPassword() || getSavedAuth());
}

function verifyAdminPassword(password) {
  if (typeof password !== 'string' || password.length === 0) return false;
  const envPwd = getEnvAdminPassword();
  // Configured process.env password always overrides any claimed fallback hash
  if (envPwd) {
    return verifyConstantTimeString(password, envPwd);
  }
  return verifyPasswordHash(password, getSavedAuth());
}

function createSessionToken() {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      exp: Date.now() + TOKEN_TTL_MS,
      nonce: crypto.randomBytes(8).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed?.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function requireAdminAuth(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  const authHeader = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match || !verifySessionToken(match[1])) {
    return res.status(401).json({ ok: false, message: 'Unauthorized. Please log in again.' });
  }
  next();
}

// ---------- Lightweight Rate Limiting ----------
const rateBuckets = new Map();

function checkRateLimit(bucketKey, maxHits, windowMs) {
  const now = Date.now();
  const entry = rateBuckets.get(bucketKey);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxHits) return false;
  entry.count += 1;
  return true;
}

function getClientKey(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function cleanStr(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`.slice(0, 80);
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

// ---------- Static Text / XML Content Types ----------
app.get(['/llms.txt', '/llms-full.txt', '/robots.txt'], (_req, res, next) => {
  res.type('text/plain; charset=utf-8');
  next();
});

app.get(['/sitemap.xml', '/sitemap_index.xml'], (_req, res, next) => {
  res.type('application/xml; charset=utf-8');
  next();
});

// ---------- Public Lead Intake API ----------
app.get('/api/backend-status', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    configured: true,
    firestoreConfigured: false,
    firebaseAuthConfigured: false,
    whatsappConfigured: true,
    missingItems: [],
  });
});

app.post('/api/appointments', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!checkRateLimit(`intake:${getClientKey(req)}`, 30, 10 * 60 * 1000)) {
    return res.status(429).json({
      ok: false,
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please send your appointment details via WhatsApp.',
    });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (typeof body.website === 'string' && body.website.trim().length > 0) {
    return res.json({ ok: true, enquiryId: 'ignored' });
  }
  const name = cleanStr(body.fullName || body.name, 120);
  const phone = cleanStr(body.phone, 30);
  if (!name || !phone) {
    return res.status(400).json({
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Patient name and phone number are required.',
    });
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
  const leads = getLeads();
  leads.unshift(lead);
  saveLeads(leads);
  return res.json({
    ok: true,
    enquiryId: lead.id,
    message: 'Your appointment request has been received. The clinic will contact you to confirm availability.',
  });
});

app.post('/api/contact', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!checkRateLimit(`intake:${getClientKey(req)}`, 30, 10 * 60 * 1000)) {
    return res.status(429).json({
      ok: false,
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please send your enquiry via WhatsApp.',
    });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (typeof body.website === 'string' && body.website.trim().length > 0) {
    return res.json({ ok: true, enquiryId: 'ignored' });
  }
  const name = cleanStr(body.name, 120);
  const phone = cleanStr(body.phone, 30);
  if (!name || !phone) {
    return res.status(400).json({
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Name and phone number are required.',
    });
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
  const leads = getLeads();
  leads.unshift(lead);
  saveLeads(leads);
  return res.json({
    ok: true,
    enquiryId: lead.id,
    message: 'Your message has been received. The clinic team will follow up shortly.',
  });
});

app.post('/api/leads/interaction', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!checkRateLimit(`click:${getClientKey(req)}`, 60, 10 * 60 * 1000)) {
    return res.status(429).json({ ok: false });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const eventType = body.type;
  if (eventType !== 'whatsapp_click' && eventType !== 'phone_click') {
    return res.status(400).json({ ok: false, message: 'Invalid interaction type.' });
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
  const leads = getLeads();
  leads.unshift(lead);
  saveLeads(leads);
  return res.json({ ok: true, id: lead.id });
});

// ---------- Password-Only Admin API ----------
app.get('/api/admin/status', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: true,
    configured: isAdminConfigured(),
    envManaged: Boolean(getEnvAdminPassword()),
    storageReady: true,
    mode: 'server',
  });
});

// One-time first-run password setup (automatically locked once claimed or if ADMIN_PASSWORD env is set)
app.post('/api/admin/setup', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (isAdminConfigured()) {
    return res.status(409).json({
      ok: false,
      message: 'Admin password is already configured. Please log in with your password.',
    });
  }
  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  if (password.length < 6 || password.length > 128) {
    return res.status(400).json({
      ok: false,
      message: 'Password must be between 6 and 128 characters.',
    });
  }
  writeJsonAtomic(AUTH_FILE, hashPassword(password));
  return res.json({ ok: true, token: createSessionToken(), envManaged: false });
});

app.post('/api/admin/login', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!checkRateLimit(`login:${getClientKey(req)}`, 12, 15 * 60 * 1000)) {
    return res.status(429).json({
      ok: false,
      message: 'Too many login attempts. Please wait a few minutes and try again.',
    });
  }
  if (!isAdminConfigured()) {
    return res.status(409).json({
      ok: false,
      code: 'SETUP_REQUIRED',
      message: 'Admin password has not been set yet. Please complete first-time setup.',
    });
  }
  const password = typeof req.body?.password === 'string' ? req.body.password.trim() : '';
  if (!verifyAdminPassword(password)) {
    return res.status(401).json({
      ok: false,
      message: 'Galat password. Kripya sahi password daal kar dobara try karein.',
    });
  }
  return res.json({
    ok: true,
    token: createSessionToken(),
    envManaged: Boolean(getEnvAdminPassword()),
  });
});

app.post('/api/admin/logout', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true });
});

app.post('/api/admin/password', requireAdminAuth, (req, res) => {
  if (getEnvAdminPassword()) {
    return res.status(400).json({
      ok: false,
      message: 'Password environment variable (ADMIN_PASSWORD) se managed hai. Settings / Secrets mein update karein.',
    });
  }
  const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword.trim() : '';
  const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword.trim() : '';
  if (!verifyAdminPassword(currentPassword)) {
    return res.status(401).json({ ok: false, message: 'Current password galat hai.' });
  }
  if (newPassword.length < 6 || newPassword.length > 128) {
    return res.status(400).json({ ok: false, message: 'New password must be between 6 and 128 characters.' });
  }
  writeJsonAtomic(AUTH_FILE, hashPassword(newPassword));
  return res.json({ ok: true, message: 'Admin password updated.' });
});

app.get('/api/admin/leads', requireAdminAuth, (req, res) => {
  const leads = getLeads();
  res.json({ ok: true, leads });
});

app.post('/api/admin/leads', requireAdminAuth, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const name = cleanStr(body.name, 120);
  const phone = cleanStr(body.phone, 30);
  if (!name || !phone) {
    return res.status(400).json({ ok: false, message: 'Patient name and phone number are required.' });
  }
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
  const leads = getLeads();
  leads.unshift(lead);
  saveLeads(leads);
  return res.status(201).json({ ok: true, lead });
});

app.patch('/api/admin/leads/:id', requireAdminAuth, (req, res) => {
  const id = req.params.id;
  if (!isValidLeadId(id)) {
    return res.status(400).json({ ok: false, message: 'Invalid lead ID.' });
  }
  const leads = getLeads();
  const index = leads.findIndex((item) => item.id === id);
  if (index === -1) {
    return res.status(404).json({ ok: false, message: 'Lead not found.' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const current = leads[index];
  const updated = { ...current, updatedAt: new Date().toISOString() };

  if (typeof body.status === 'string') {
    if (!ALLOWED_STATUSES.has(body.status)) {
      return res.status(400).json({ ok: false, message: 'Invalid status value.' });
    }
    updated.status = body.status;
  }
  if (typeof body.adminNotes === 'string') {
    updated.adminNotes = cleanStr(body.adminNotes, 2000);
  }
  if (typeof body.name === 'string') updated.name = cleanStr(body.name, 120);
  if (typeof body.phone === 'string') updated.phone = cleanStr(body.phone, 30);
  if (typeof body.branch === 'string') updated.branch = cleanStr(body.branch, 160);
  if (typeof body.treatment === 'string') updated.treatment = cleanStr(body.treatment, 160);
  if (typeof body.message === 'string') updated.message = cleanStr(body.message, 2000);

  leads[index] = updated;
  saveLeads(leads);
  return res.json({ ok: true, lead: updated });
});

app.delete('/api/admin/leads/:id', requireAdminAuth, (req, res) => {
  const id = req.params.id;
  if (!isValidLeadId(id)) {
    return res.status(400).json({ ok: false, message: 'Invalid lead ID.' });
  }
  const leads = getLeads();
  const next = leads.filter((item) => item.id !== id);
  if (next.length === leads.length) {
    return res.status(404).json({ ok: false, message: 'Lead not found.' });
  }
  saveLeads(next);
  return res.json({ ok: true });
});

// ---------- Block Internal / Sensitive Paths ----------
const BLOCKED_PATHS = new Set([
  '/server.js',
  '/worker.js',
  '/package.json',
  '/package-lock.json',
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
  '/bun.lock',
]);

app.get(['/admin', '/admin/'], (_req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'admin', 'index.html'));
});

app.use((req, res, next) => {
  if (BLOCKED_PATHS.has(req.path) || req.path.startsWith('/.data')) {
    return res.status(404).sendFile(path.join(__dirname, '404.html'));
  }
  if (req.path.startsWith('/admin/')) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});

const REVALIDATE_ASSETS = new Set([
  'firebase-leads.js',
  'admin-app.js',
  'index-BbG3xNzY.js',
]);

app.use(
  express.static(__dirname, {
    index: 'index.html',
    extensions: ['html'],
    setHeaders: (res, filePath) => {
      const base = path.basename(filePath);
      if (REVALIDATE_ASSETS.has(base)) {
        res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      } else if (
        filePath.includes(`${path.sep}assets${path.sep}`) ||
        filePath.includes(`${path.sep}src${path.sep}assets${path.sep}`)
      ) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  })
);

app.use((_req, res) => {
  const notFoundPath = path.join(__dirname, '404.html');
  if (fs.existsSync(notFoundPath)) {
    return res.status(404).sendFile(notFoundPath);
  }
  res.status(404).sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});
