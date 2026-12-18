// Shared building blocks for every customer-facing email, so the reminder, booking
// confirmation and gift-card emails all look like one brand.
//
// Email-client constraints shape the markup: table layout, inline styles only, no web
// fonts or CSS variables (Gmail/Outlook strip them), widths capped at 600px, and every
// colour hard-coded from the site's design tokens (web/src/design-system/tokens).

export const BRAND = {
  ink: '#000000',
  accent: '#c17a90',
  accentDark: '#a35f75',
  accentMuted: '#f6e6ea',
  text: '#161214',
  muted: '#6b6266',
  border: '#e5dfe1',
  page: '#f7f3f4',
};

export const FONT = "'Helvetica Neue', Helvetica, Arial, sans-serif";
export const SERIF = "Georgia, 'Times New Roman', serif";

// Every value that came from a customer or an admin (names, notes, service names) must
// go through this — the HTML is rendered by the recipient's mail client.
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const rand = (cents) => `R${((cents || 0) / 100).toFixed(2)}`;

export function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} hr ${m} min` : `${h} hr${h > 1 ? 's' : ''}`;
}

// 'YYYY-MM-DD' -> 'Monday, 28 December 2026'. Parsed as a calendar date (UTC midnight,
// formatted in UTC) so the server's own timezone can never shift it a day.
export function formatLongDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

export const bookingReference = (appointmentId) => String(appointmentId).slice(-6).toUpperCase();

export const cleanSiteUrl = (url) => String(url || '').replace(/\/+$/, '');

// Google Calendar wants UTC instants as YYYYMMDDTHHMMSSZ.
const gcalStamp = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function googleCalendarUrl({ title, startsAt, durationMinutes, details, location }) {
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
  return (
    'https://calendar.google.com/calendar/render?action=TEMPLATE' +
    `&text=${encodeURIComponent(title)}` +
    `&dates=${gcalStamp(startsAt)}/${gcalStamp(endsAt)}` +
    `&details=${encodeURIComponent(details || '')}` +
    `&location=${encodeURIComponent(location || '')}`
  );
}

export const mapsUrl = (address) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address || '')}`;

export function whatsappUrl(phone, message) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  // Local SA numbers (0xx...) -> international 27xx... for wa.me links.
  const intl = digits.startsWith('0') ? `27${digits.slice(1)}` : digits;
  return `https://wa.me/${intl}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
}

export function button(href, label, { primary = true } = {}) {
  const bg = primary ? BRAND.accent : '#ffffff';
  const color = primary ? '#ffffff' : BRAND.accentDark;
  return `<a href="${esc(href)}" target="_blank" style="display:inline-block;background:${bg};color:${color};border:1px solid ${BRAND.accent};font-family:${FONT};font-size:14px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:6px;margin:4px 6px 4px 0;">${esc(label)}</a>`;
}

export function detailRow(label, valueHtml) {
  return `<tr>
    <td style="padding:10px 0;border-bottom:1px solid ${BRAND.border};font-family:${FONT};font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:${BRAND.muted};width:38%;vertical-align:top;">${esc(label)}</td>
    <td style="padding:10px 0;border-bottom:1px solid ${BRAND.border};font-family:${FONT};font-size:15px;color:${BRAND.text};vertical-align:top;">${valueHtml}</td>
  </tr>`;
}

export function detailTable(rowsHtml) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rowsHtml}</table>`;
}

export function moneyRow(label, value, { bold = false } = {}) {
  return `<tr>
    <td style="padding:6px 0;font-family:${FONT};font-size:14px;color:${bold ? BRAND.text : BRAND.muted};${bold ? 'font-weight:bold;' : ''}">${esc(label)}</td>
    <td align="right" style="padding:6px 0;font-family:${FONT};font-size:14px;color:${BRAND.text};${bold ? 'font-weight:bold;' : ''}">${esc(value)}</td>
  </tr>`;
}

export function moneyTable(rowsHtml) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-top:1px solid ${BRAND.border};">${rowsHtml}</table>`;
}

export const moneyDivider = `<tr><td colspan="2" style="border-top:1px solid ${BRAND.border};font-size:0;line-height:0;">&nbsp;</td></tr>`;

export function sectionTitle(title) {
  return `<p style="margin:28px 0 8px;font-family:${SERIF};font-size:18px;color:${BRAND.text};">${esc(title)}</p>`;
}

export function bulletList(items) {
  return `<ul style="margin:0;padding-left:20px;font-family:${FONT};font-size:14px;line-height:1.6;color:${BRAND.text};">${items
    .map((p) => `<li style="margin-bottom:6px;">${esc(p)}</li>`)
    .join('')}</ul>`;
}

// The pink "hero" card used for the appointment date/time or a gift card's code.
export function highlightCard({ eyebrow, title, subtitle, footnote, titleStyle = '' }) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.accentMuted};border-radius:8px;">
    <tr><td align="center" style="padding:22px 16px;">
      <p style="margin:0;font-family:${FONT};font-size:12px;letter-spacing:0.1em;text-transform:uppercase;color:${BRAND.accentDark};font-weight:bold;">${esc(eyebrow)}</p>
      <p style="margin:8px 0 4px;font-family:${SERIF};font-size:22px;color:${BRAND.text};${titleStyle}">${esc(title)}</p>
      ${subtitle ? `<p style="margin:0;font-family:${FONT};font-size:18px;font-weight:bold;color:${BRAND.text};">${esc(subtitle)}</p>` : ''}
      ${footnote ? `<p style="margin:4px 0 0;font-family:${FONT};font-size:13px;color:${BRAND.muted};">${esc(footnote)}</p>` : ''}
    </td></tr>
  </table>`;
}

// A bordered call-out box (e.g. "Plans changed?").
export function calloutBox({ title, body, buttonsHtml = '' }) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${BRAND.border};border-radius:8px;">
    <tr><td style="padding:18px 20px;">
      <p style="margin:0 0 6px;font-family:${FONT};font-size:15px;font-weight:bold;color:${BRAND.text};">${esc(title)}</p>
      <p style="margin:0 0 10px;font-family:${FONT};font-size:14px;line-height:1.6;color:${BRAND.muted};">${esc(body)}</p>
      ${buttonsHtml}
    </td></tr>
  </table>`;
}

/**
 * Wraps body sections in the branded shell (logo header, intro, footer).
 * `sections` is an array of HTML strings, each rendered as its own padded row.
 */
export function renderLayout({ settings, clientUrl, subject, preheader, eyebrow, heading, intro, sections, footerNote }) {
  const business = settings.businessName || 'NailsByMandisa';
  const contact = settings.contact || {};
  const social = settings.socialLinks || {};
  const site = cleanSiteUrl(clientUrl);

  const socialLinks = [
    ['Instagram', social.instagram],
    ['Facebook', social.facebook],
    ['TikTok', social.tiktok],
  ]
    .filter(([, url]) => url)
    .map(([name, url]) => `<a href="${esc(url)}" target="_blank" style="color:${BRAND.accent};text-decoration:none;">${name}</a>`)
    .join(' &nbsp;·&nbsp; ');

  const sectionRows = sections
    .filter(Boolean)
    .map((html, i, all) => `<tr><td style="padding:${i === 0 ? '24px' : '0'} 32px ${i === all.length - 1 ? '32px' : '0'};">${html}</td></tr>`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.page};">
<tr><td align="center" style="padding:24px 12px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid ${BRAND.border};">

    <tr><td align="center" style="background:${BRAND.ink};padding:22px 24px;">
      <a href="${esc(site)}" target="_blank"><img src="${esc(site)}/brand/logo-lockup.png" width="200" alt="${esc(business)} — Clean. Chic. Creative" style="display:block;width:200px;max-width:70%;height:auto;border:0;color:#ffffff;font-family:${SERIF};font-size:22px;"></a>
    </td></tr>

    <tr><td style="padding:32px 32px 0;">
      <p style="margin:0 0 6px;font-family:${FONT};font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:${BRAND.accent};font-weight:bold;">${esc(eyebrow)}</p>
      <h1 style="margin:0 0 14px;font-family:${SERIF};font-size:26px;line-height:1.25;color:${BRAND.text};font-weight:normal;">${esc(heading)}</h1>
      <p style="margin:0;font-family:${FONT};font-size:15px;line-height:1.6;color:${BRAND.text};">${esc(intro)}</p>
    </td></tr>

    ${sectionRows}

    <tr><td align="center" style="background:${BRAND.ink};padding:24px 24px;">
      <p style="margin:0 0 6px;font-family:${SERIF};font-size:16px;color:#ffffff;letter-spacing:0.12em;">${esc(business.toUpperCase())}</p>
      <p style="margin:0 0 10px;font-family:${FONT};font-size:13px;line-height:1.6;color:#bdb4b8;">
        ${esc(contact.address || '')}<br>
        ${contact.phone ? `<a href="tel:${esc(contact.phone)}" style="color:#ffffff;text-decoration:none;">${esc(contact.phone)}</a>` : ''}${contact.phone && contact.email ? ' &nbsp;·&nbsp; ' : ''}${contact.email ? `<a href="mailto:${esc(contact.email)}" style="color:#ffffff;text-decoration:none;">${esc(contact.email)}</a>` : ''}
      </p>
      ${socialLinks ? `<p style="margin:0 0 12px;font-family:${FONT};font-size:13px;">${socialLinks}</p>` : ''}
      ${footerNote ? `<p style="margin:0;font-family:${FONT};font-size:11px;line-height:1.5;color:#8a8286;">${esc(footerNote)}</p>` : ''}
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>`;
}

export function textFooter(settings) {
  const c = settings.contact || {};
  return `${settings.businessName || 'NailsByMandisa'} · ${[c.address, c.phone, c.email].filter(Boolean).join(' · ')}`;
}
