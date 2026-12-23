import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.use(express.json());

// Security headers (allow iframe embedding for AI Studio preview)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// Explicit text/plain and application/xml content types matching _headers
app.get(['/llms.txt', '/llms-full.txt', '/robots.txt'], (_req, res, next) => {
  res.type('text/plain; charset=utf-8');
  next();
});

app.get(['/sitemap.xml', '/sitemap_index.xml'], (_req, res, next) => {
  res.type('application/xml; charset=utf-8');
  next();
});

// API stubs preserving static Cloudflare Pages WhatsApp enquiry behavior without 404 console errors
app.get('/api/backend-status', (_req, res) => {
  res.json({
    configured: false,
    firestoreConfigured: false,
    firebaseAuthConfigured: false,
    whatsappConfigured: true,
    missingItems: [],
  });
});

app.post('/api/appointments', (_req, res) => {
  res.json({
    ok: false,
    code: 'BACKEND_NOT_CONFIGURED',
    message: 'Your appointment details are ready below to send directly via WhatsApp.',
  });
});

app.post('/api/contact', (_req, res) => {
  res.json({
    ok: false,
    code: 'BACKEND_NOT_CONFIGURED',
    message: 'Your message is ready below to send directly via WhatsApp.',
  });
});

// Block direct access to server/config/archive/internal rule files
const BLOCKED_PATHS = new Set([
  '/server.js',
  '/package.json',
  '/package-lock.json',
  '/metadata.json',
  '/wrangler.jsonc',
  '/.assetsignore',
  '/_headers',
  '/dr-archana-sharma-cloudflare-pages.zip',
  '/firebase-blueprint.json',
  '/firestore.rules',
  '/security_spec.md',
  '/firestore.rules.test.ts',
  '/eslint.config.js',
  '/bun.lock',
]);

// Serve /admin directly right after the website URL (no redirect)
app.get(['/admin', '/admin/'], (_req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'admin', 'index.html'));
});

app.use((req, res, next) => {
  if (BLOCKED_PATHS.has(req.path)) {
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

// Serve static assets and pre-rendered HTML directories
app.use(
  express.static(__dirname, {
    index: 'index.html',
    extensions: ['html'],
    setHeaders: (res, filePath) => {
      const base = path.basename(filePath);
      if (base === 'firebase-applet-config.json') {
        res.setHeader('Cache-Control', 'no-store');
      } else if (REVALIDATE_ASSETS.has(base)) {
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

// Fallback for unknown routes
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
