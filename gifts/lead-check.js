// Checks the gift form: a full name, a real-looking email and a real-looking phone number.
// One file for both sides: the page imports it to show errors early, and worker.js imports it
// so a request that skips the page is still refused.

const DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9' };
const toWestern = s => s.replace(/[٠-٩۰-۹]/g, d => DIGITS[d]);

// Disposable or placeholder email domains, and common typos of real ones.
const JUNK_DOMAIN = /(^|\.)(mailinator|yopmail|guerrillamail|10minutemail|tempmail|temp-mail|trashmail|sharklasers|getnada|dispostable|maildrop|throwawaymail|fakeinbox|example|test|email)\.[a-z.]+$/;
const TYPO_DOMAIN = /^(gmial|gmai|gamil|gmaill|gnail|hotmial|hotmal|hotmil|yaho|yahooo|outlok|outlookk|iclod|icloud?d)\.|\.(con|cmo|comm|om|cm)$/;

// Mobile and landline shapes for the Gulf; any other country needs + and its code.
const GULF = [
  [/^\+971/, /^\+971(5[024568]\d{7}|[2-9]\d{7})$/],
  [/^\+966/, /^\+966(5\d{8}|1\d{7})$/],
  [/^\+965/, /^\+965[2569]\d{7}$/],
  [/^\+974/, /^\+974[34567]\d{7}$/],
  [/^\+973/, /^\+973[136]\d{7}$/],
  [/^\+968/, /^\+968[279]\d{7}$/],
];

export function checkLead({ name = '', email = '', phone = '' }) {
  // Name: at least two words, letters only, each word at least two letters.
  const n = String(name).trim().replace(/\s+/g, ' ').slice(0, 80);
  const words = n.split(' ').map(w => w.replace(/[ً-ْـ'’.-]/g, ''));
  if (words.length < 2 || words.some(w => w.length < 2) || !/^[\p{L}ً-ْـ'’. -]+$/u.test(n)
      || /(\p{L})\1\1/u.test(n)) return { error: 'name' };

  // Email: normal shape, a real domain, no disposable or misspelled domain.
  const e = String(email).trim().toLowerCase().slice(0, 120);
  const m = e.match(/^([a-z0-9._%+-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})$/);
  if (!m || /^\.|\.$|\.\./.test(m[1]) || /\.\.|-\.|\.-/.test(m[2])) return { error: 'email' };
  if (JUNK_DOMAIN.test(m[2]) || TYPO_DOMAIN.test(m[2])) return { error: 'email' };

  // Phone: UAE local numbers (05…) become +971; other numbers need + or 00 and the country code.
  let p = toWestern(String(phone)).replace(/[\s\-().]/g, '');
  if (p.startsWith('00')) p = '+' + p.slice(2);
  if (/^05\d{8}$/.test(p)) p = '+971' + p.slice(1);
  else if (/^5\d{8}$/.test(p)) p = '+971' + p;
  if (!/^\+[1-9]\d{7,14}$/.test(p)) return { error: 'phone' };
  const gulf = GULF.find(([cc]) => cc.test(p));
  if (gulf && !gulf[1].test(p)) return { error: 'phone' };
  const tail = p.slice(-8);
  if (/^(\d)\1+$/.test(tail.slice(1)) || '0123456789'.includes(tail) || '9876543210'.includes(tail)) return { error: 'phone' };

  return { name: n, email: e, phone: p };
}
