// Cloudflare Worker: serves the static site, and handles the gifts form at POST /api/gift.
// The form data goes to the «Customer Intelligence OS» sheet through its Apps Script web app.
// SHEET_URL (the Apps Script /exec URL) is a plain var in wrangler.jsonc.
// SHEET_TOKEN (the script's SHARED_TOKEN) is a secret: set it in Cloudflare, never in the repo.

import { checkLead } from './gifts/lead-check.js';

const GIFTS = new Set(['claude-desk', '30-days', 'first-product', 'b2a']);
// The name a downloaded PDF is saved under, so people remember who it came from.
const PDF_NAMES = {
  'claude-desk': 'وظّف Claude في مشروعك - دليل عيسى المناعي.pdf',
  '30-days': '30 يوم مع Claude - دليل عيسى المناعي.pdf',
  'first-product': 'من خبرتك لأول منتج - دليل عيسى المناعي.pdf',
  'b2a': 'جهّز موقعك للوكلاء - دليل عيسى المناعي.pdf',
};
// Where the form was sent from, and the role a visitor picks. Anything else is stored as unknown.
const SOURCES = { 'gifts-page': 'صفحة الهدايا', 'ai-agent-os': 'صفحة نظام التشغيل بالوكلاء' };
const ROLES = { employee: 'موظف', manager: 'مدير', entity: 'يمثّل جهة' };
const clean = (v, max) => String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const giftTitle = g => PDF_NAMES[g].replace(' - دليل عيسى المناعي.pdf', '');
const ALLOWED_ORIGINS = /^(https:\/\/(www\.)?eissaalmannaei\.ae|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;

const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });

// Guides open only after the form: a cookie lists the gifts this browser has unlocked.
// It stops casual link sharing; it is not meant to be tamper-proof.
const COOKIE = 'eg_gifts';
const unlocked = request => {
  const m = (request.headers.get('cookie') || '').match(/(?:^|;\s*)eg_gifts=([^;]*)/);
  return new Set((m ? decodeURIComponent(m[1]) : '').split('.').filter(g => GIFTS.has(g)));
};
const unlockCookie = (request, gift) => {
  const set = unlocked(request); set.add(gift);
  return `${COOKIE}=${[...set].join('.')}; Path=/; Max-Age=31536000; SameSite=Lax; Secure`;
};
// /gifts/<slug>/... (the web guide) and /gifts/files/<slug>.pdf
const gatedGift = path => {
  const m = path.match(/^\/gifts\/(?:files\/([a-z0-9-]+)\.pdf|([a-z0-9-]+)(?:\/.*)?)$/);
  const g = m && (m[1] || m[2]);
  return g && GIFTS.has(g) ? g : null;
};

async function handleGift(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'method' }, 405);
  const origin = request.headers.get('origin');
  if (origin && !ALLOWED_ORIGINS.test(origin)) return json({ ok: false, error: 'origin' }, 403);

  let b;
  try { b = await request.json(); } catch { return json({ ok: false, error: 'invalid' }, 400); }
  const gift = String(b.gift || '');
  const ig = String(b.ig || '').trim().replace(/^@/, '');
  const mc = String(b.mc || '').trim();
  const file = `/gifts/files/${gift}.pdf`;
  const guide = `/gifts/${gift}/`;

  if (!GIFTS.has(gift)) return json({ ok: false, error: 'invalid' }, 400);
  // No gift without a full name, a real-looking email and phone number.
  const lead = checkLead({ name: b.name, email: b.email, phone: b.phone });
  if (lead.error) return json({ ok: false, error: lead.error }, 400);
  const { name, email, phone } = lead;
  if (ig && !/^[A-Za-z0-9._]{1,30}$/.test(ig)) return json({ ok: false, error: 'invalid' }, 400);
  // Honeypot: bots fill the hidden field. Answer as if it worked, record nothing.
  if (b.website) return json({ ok: true, file, guide });

  // Optional details. Free text is trimmed and capped; the page asks people not to write confidential data.
  const source = SOURCES[b.source] ? b.source : 'gifts-page';
  const role = ROLES[b.role] ? b.role : '';
  const org = clean(b.org, 80);
  const task = clean(b.task, 240);
  const consent = b.consent === true;

  const event = {
    token: env.SHEET_TOKEN,
    event_type: 'LEAD_MAGNET_REQUEST',
    channel: 'website',
    lead_magnet_id: 'LM-' + gift,
    campaign_id: source,
    name, email, phone, ig_username: ig,
    // Structured fields for the Gift_Requests tab (Code.gs 1.2.0+).
    gift_title: giftTitle(gift), gift_file: PDF_NAMES[gift], source_page: SOURCES[source],
    role: role ? ROLES[role] : '', organization: org, recurring_task: task, marketing_consent: consent,
    // The same details as one readable line, kept in Interactions.Raw_Response on any Code.gs version.
    raw_response: [
      'الهدية: ' + giftTitle(gift), 'الملف: ' + PDF_NAMES[gift], 'الصفحة: ' + SOURCES[source],
      role && 'الدور: ' + ROLES[role], org && 'الجهة: ' + org, task && 'المهمة المتكررة: ' + task,
      'موافقة التواصل: ' + (consent ? 'نعم' : 'لا'),
    ].filter(Boolean).join(' | '),
  };
  if (/^[0-9]{1,20}$/.test(mc)) event.manychat_contact_id = mc;

  // The gift is delivered even if the sheet is down; the failure is logged for follow-up.
  if (env.SHEET_URL && env.SHEET_TOKEN) {
    try {
      const r = await fetch(env.SHEET_URL, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(event),
        signal: AbortSignal.timeout(10000),
      });
      const out = await r.json().catch(() => ({}));
      if (!out.ok) console.error('sheet_rejected', gift, out.error || r.status);
      // A separate consent event, so Customers.Email_Marketing_Consent is set only when the box was ticked.
      if (out.ok && consent) {
        await fetch(env.SHEET_URL, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token: env.SHEET_TOKEN, event_type: 'CONSENT_GIVEN', channel: 'website', campaign_id: source, email, raw_response: 'موافقة على التواصل من ' + SOURCES[source] }),
          signal: AbortSignal.timeout(10000),
        }).catch(err => console.error('consent_unreachable', gift, String(err)));
      }
    } catch (err) {
      console.error('sheet_unreachable', gift, String(err));
    }
  } else {
    console.error('sheet_not_configured', gift);
  }
  return json({ ok: true, file, guide }, 200, { 'set-cookie': unlockCookie(request, gift) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/gift') return handleGift(request, env);
    const gift = gatedGift(url.pathname);
    if (gift) {
      if (!unlocked(request).has(gift)) return Response.redirect(`${url.origin}/gifts/?g=${gift}`, 302);
      const res = await env.ASSETS.fetch(request);
      const out = new Response(res.body, res);
      out.headers.set('cache-control', 'private, no-store');
      out.headers.set('x-robots-tag', 'noindex');
      if (url.pathname.endsWith('.pdf') && PDF_NAMES[gift]) {
        out.headers.set('content-disposition',
          `attachment; filename="Eissa-Almannaei-${gift}.pdf"; filename*=UTF-8''${encodeURIComponent(PDF_NAMES[gift])}`);
      }
      return out;
    }
    return env.ASSETS.fetch(request);
  },
};
