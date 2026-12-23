/**
 * Zero-Firebase public lead-capture adapter for Dr. Archana Sharma – Naraina Dental Centre.
 * Sends appointment forms, contact forms, WhatsApp clicks, and phone clicks directly
 * to the clinic backend API (/api/*) on both Express preview and Cloudflare Workers.
 */
const recentClicks = new Map();

function cleanStr(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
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

async function postJson(url, payload, keepalive = false) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) return null;
    return data;
  } catch {
    return null;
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
  if (typeof input.website === 'string' && input.website.trim().length > 0) {
    return { ok: true, enquiryId: 'ignored' };
  }
  const ctx = getPageContext();
  const data = await postJson('/api/appointments', {
    fullName: cleanStr(input.fullName || input.name, 120),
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
  });
  if (data?.ok) return data;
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
  if (typeof input.website === 'string' && input.website.trim().length > 0) {
    return { ok: true, enquiryId: 'ignored' };
  }
  const ctx = getPageContext();
  const data = await postJson('/api/contact', {
    name: cleanStr(input.name, 120),
    phone: cleanStr(input.phone, 30),
    email: cleanStr(input.email, 160),
    subject: cleanStr(input.subject, 160),
    message: cleanStr(input.message, 2000),
    pagePath: ctx.pagePath,
    pageTitle: ctx.pageTitle,
    referrer: ctx.referrer,
  });
  if (data?.ok) return data;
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
  // Dedupe by eventType + pagePath within 2s so React onClick + global delegated click never double-save
  const dedupeKey = `${eventType}|${ctx.pagePath}`;
  const now = Date.now();
  if (now - (recentClicks.get(dedupeKey) || 0) < 2000) return false;
  recentClicks.set(dedupeKey, now);

  const payload = {
    type: eventType,
    source,
    treatment,
    branch,
    message,
    pagePath: ctx.pagePath,
    pageTitle: ctx.pageTitle,
    referrer: ctx.referrer,
  };

  const data = await postJson('/api/leads/interaction', payload, true);
  return Boolean(data?.ok);
}

function attachGlobalClickCapture() {
  if (typeof document === 'undefined' || window.__ndcClickCaptureAttached) return;
  window.__ndcClickCaptureAttached = true;

  document.addEventListener(
    'click',
    (event) => {
      try {
        if (window.location.pathname.startsWith('/admin')) return;
        const anchor = event.target?.closest?.('a[href]');
        if (!anchor) return;
        const href = anchor.getAttribute('href') || '';
        const label = cleanStr(anchor.textContent || anchor.getAttribute('aria-label') || '', 80);

        if (/^tel:/i.test(href)) {
          const phone = href.replace(/^tel:/i, '').trim();
          void trackInteractionLead('phone_click', {
            source: label || 'phone_link',
            message: phone ? `Clicked Call: ${phone}` : 'Clicked Call button',
          });
          return;
        }

        if (/wa\.me|api\.whatsapp\.com/i.test(href)) {
          let waText = '';
          try {
            const parsed = new URL(href, window.location.origin);
            waText = parsed.searchParams.get('text') || '';
          } catch {
            // ignore URL parse error
          }
          void trackInteractionLead('whatsapp_click', {
            source: label || 'whatsapp_link',
            message: cleanStr(waText, 2000) || 'Clicked WhatsApp button on website',
          });
        }
      } catch {
        // Never interrupt visitor navigation
      }
    },
    true
  );
}

if (typeof window !== 'undefined') {
  window.__ndcLeads = {
    saveAppointmentLead,
    saveContactLead,
    trackInteractionLead,
  };
  attachGlobalClickCapture();
}
