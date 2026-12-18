// Branded appointment emails — the booking confirmation (sent once the deposit is paid)
// and the reminder (sent reminderHoursBefore the appointment). Pure functions: they take
// already-loaded data and return { subject, preheader, html, text }; who gets an email and
// when stays decided in paymentsService / remindersService.
import {
  BRAND,
  FONT,
  esc,
  rand,
  formatDuration,
  formatLongDate,
  bookingReference,
  cleanSiteUrl,
  googleCalendarUrl,
  mapsUrl,
  whatsappUrl,
  button,
  detailRow,
  detailTable,
  moneyRow,
  moneyTable,
  moneyDivider,
  sectionTitle,
  bulletList,
  highlightCard,
  calloutBox,
  renderLayout,
  textFooter,
} from './layout.js';

// Everything both emails derive from the same appointment.
function appointmentContext({ appointment, services, stylistName, settings, startsAt, isGuest, clientUrl }) {
  const business = settings.businessName || 'NailsByMandisa';
  const contact = settings.contact || {};
  const site = cleanSiteUrl(clientUrl);
  const reference = bookingReference(appointment._id);
  const serviceNames = services.map((s) => s.name);
  const serviceSummary = serviceNames.join(', ') || 'your appointment';
  const longDate = formatLongDate(appointment.date);
  const timeRange = `${appointment.startTime} – ${appointment.endTime}`;
  const duration = formatDuration(appointment.totalDurationMinutes);
  const directions = mapsUrl(contact.address || business);
  const calendar = googleCalendarUrl({
    title: `${business} – ${serviceSummary}`,
    startsAt,
    durationMinutes: appointment.totalDurationMinutes,
    details: `Booking ref ${reference}${stylistName ? ` · with ${stylistName}` : ''}\n${site}`,
    location: contact.address,
  });
  const whatsapp = whatsappUrl(
    contact.whatsapp,
    `Hi ${business}, about my booking ${reference} on ${appointment.date} at ${appointment.startTime}.`
  );
  return { business, contact, site, reference, serviceNames, serviceSummary, longDate, timeRange, duration, directions, calendar, whatsapp, isGuest };
}

// What's been paid and what's still owed. Covers both the usual deposit flow (amount
// paid + discount/points/gift-card credits = the deposit) and an admin recording a full
// in-salon payment (amount paid = the whole total). Without a payment document it falls
// back to "the deposit was paid", same as the booking confirmation page.
function paymentBreakdown(appointment, payment) {
  const paidCents = payment?.amountCents ?? appointment.depositCents;
  const credits = [
    payment?.discountValueCents ? [`Discount code ${payment.discountCode || ''}`.trim(), payment.discountValueCents] : null,
    payment?.redemptionValueCents ? [`Loyalty points (${payment.pointsRedeemed})`, payment.redemptionValueCents] : null,
    payment?.giftCardValueCents ? [`Gift card ${payment.giftCardCode || ''}`.trim(), payment.giftCardValueCents] : null,
  ].filter(Boolean);
  const creditCents = credits.reduce((sum, [, v]) => sum + v, 0);
  const coveredCents = Math.max(appointment.depositCents, paidCents + creditCents);
  const balanceCents = Math.max(0, appointment.totalPriceCents - coveredCents);
  return { paidCents, credits, coveredCents, balanceCents };
}

function whenSection(ctx) {
  return `${highlightCard({ eyebrow: 'Date & time', title: ctx.longDate, subtitle: ctx.timeRange, footnote: `Approx. ${ctx.duration}` })}
    <div style="padding-top:14px;text-align:center;">${button(ctx.calendar, 'Add to calendar')}${button(ctx.directions, 'Get directions', { primary: false })}</div>`;
}

function detailsSection(ctx, { appointment, services, stylistName }) {
  const servicesHtml = services.length
    ? services
        .map((s) => `<div style="margin-bottom:4px;">${esc(s.name)} <span style="color:${BRAND.muted};font-size:13px;">· ${esc(formatDuration(s.durationMinutes))}</span></div>`)
        .join('')
    : '—';
  return `${sectionTitle('Booking details')}${detailTable(
    detailRow('Booking ref', `<strong style="letter-spacing:0.08em;">${esc(ctx.reference)}</strong>`) +
      detailRow(services.length > 1 ? 'Services' : 'Service', servicesHtml) +
      (stylistName ? detailRow('Your stylist', esc(stylistName)) : '') +
      detailRow(
        'Location',
        `${esc(ctx.contact.address || '')}<br><a href="${esc(ctx.directions)}" target="_blank" style="color:${BRAND.accent};font-size:13px;text-decoration:none;">Open in Google Maps &rarr;</a>`
      ) +
      (appointment.notes ? detailRow('Your notes', esc(appointment.notes)) : '')
  )}`;
}

function policyLines(settings, balanceCents) {
  const grace = settings.lateArrival?.graceMinutes;
  const lateFee = settings.lateArrival?.feeCents;
  const noticeHours = settings.cancellationNoticeHours;
  return [
    'Please arrive 5–10 minutes early so we can start on time.',
    grace != null
      ? `We hold your slot for ${grace} minutes.${lateFee ? ` Arriving later than that may carry a ${rand(lateFee)} late fee, or your service may need to be shortened or rescheduled.` : ''}`
      : null,
    noticeHours ? `Need to cancel or reschedule? Please let us know at least ${noticeHours} hours before your appointment.` : null,
    balanceCents > 0 ? `Your remaining balance of ${rand(balanceCents)} is payable at the salon after your service.` : 'Your booking is fully paid — nothing more is due at the salon.',
  ].filter(Boolean);
}

function manageSection(ctx) {
  const buttons = ctx.isGuest
    ? ctx.whatsapp
      ? button(ctx.whatsapp, 'Reschedule via WhatsApp')
      : ''
    : button(`${ctx.site}/account/bookings`, 'Manage my booking') + (ctx.whatsapp ? button(ctx.whatsapp, 'WhatsApp us', { primary: false }) : '');
  return calloutBox({
    title: 'Plans changed?',
    body: ctx.isGuest
      ? 'Just send us a WhatsApp or give us a call and we\u2019ll help you find a new time.'
      : 'You can view, reschedule or cancel your booking from your account, or message us on WhatsApp.',
    buttonsHtml: buttons,
  });
}

function detailsText(ctx, { appointment, stylistName }) {
  return [
    `Date:        ${ctx.longDate}`,
    `Time:        ${ctx.timeRange} (approx. ${ctx.duration})`,
    `Booking ref: ${ctx.reference}`,
    `Service(s):  ${ctx.serviceNames.join(', ') || '—'}`,
    stylistName ? `Stylist:     ${stylistName}` : null,
    `Location:    ${ctx.contact.address || ''}`,
    `Directions:  ${ctx.directions}`,
    appointment.notes ? `Your notes:  ${appointment.notes}` : null,
  ];
}

function manageText(ctx) {
  return ctx.isGuest
    ? `Plans changed? WhatsApp or call us: ${ctx.contact.whatsapp || ctx.contact.phone || ''}`
    : `Manage your booking: ${ctx.site}/account/bookings`;
}

// Guests give one full-name field; greet them by the first word of it, like account holders.
const greetingName = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

const joinText = (lines) => lines.filter((l) => l !== null).join('\n');

/**
 * Reminder, sent shortly before the appointment.
 * @param {object} p  { appointment, firstName, services, stylistName, settings, startsAt, isGuest, clientUrl, payment? }
 */
export function buildAppointmentReminderEmail(p) {
  const { appointment, firstName, settings } = p;
  const ctx = appointmentContext(p);
  const { coveredCents, balanceCents } = paymentBreakdown(appointment, p.payment);
  const policies = policyLines(settings, balanceCents);

  const subject = `Reminder: ${ctx.serviceSummary} on ${ctx.longDate} at ${appointment.startTime}`;
  const preheader = `See you ${ctx.longDate} at ${appointment.startTime}${p.stylistName ? ` with ${p.stylistName}` : ''}. Booking ref ${ctx.reference}.`;

  const html = renderLayout({
    settings,
    clientUrl: p.clientUrl,
    subject,
    preheader,
    eyebrow: 'Appointment reminder',
    heading: `We can't wait to see you, ${greetingName(firstName)}`,
    intro: `This is a friendly reminder of your upcoming appointment at ${ctx.business}. Everything you need is below.`,
    sections: [
      whenSection(ctx),
      detailsSection(ctx, p),
      `${sectionTitle('Payment summary')}${moneyTable(
        moneyRow('Total', rand(appointment.totalPriceCents)) +
          (appointment.isOffPeak ? moneyRow('Includes after-hours surcharge', rand(settings.offPeakSurchargeCents)) : '') +
          moneyRow('Already paid', `– ${rand(coveredCents)}`) +
          moneyDivider +
          moneyRow('Balance due at the salon', rand(balanceCents), { bold: true })
      )}`,
      `${sectionTitle('Before your visit')}${bulletList(policies)}`,
      `<div style="padding-top:24px;">${manageSection(ctx)}</div>`,
    ],
    footerNote: `You're receiving this because you have a confirmed booking with ${ctx.business}.`,
  });

  const text = joinText([
    `APPOINTMENT REMINDER — ${ctx.business}`,
    '',
    `Hi ${greetingName(firstName)},`,
    'This is a friendly reminder of your upcoming appointment.',
    '',
    ...detailsText(ctx, p),
    '',
    'PAYMENT',
    `Total:                    ${rand(appointment.totalPriceCents)}`,
    `Already paid:             -${rand(coveredCents)}`,
    `Balance due at the salon: ${rand(balanceCents)}`,
    '',
    'BEFORE YOUR VISIT',
    ...policies.map((l) => `- ${l}`),
    '',
    manageText(ctx),
    `Add to Google Calendar: ${ctx.calendar}`,
    '',
    textFooter(settings),
  ]);

  return { subject, preheader, html, text };
}

/**
 * Booking confirmation, sent once the deposit (or a full in-salon payment) is recorded.
 * @param {object} p  same as the reminder, plus:
 *   payment       the paid payment document (amount + discount/points/gift-card breakdown), or null
 *   pointsEarned  loyalty points this payment earns (signed-in clients only), or 0
 */
export function buildBookingConfirmationEmail(p) {
  const { appointment, firstName, settings, payment, pointsEarned = 0 } = p;
  const ctx = appointmentContext(p);

  const { paidCents, credits, balanceCents } = paymentBreakdown(appointment, payment);
  const policies = policyLines(settings, balanceCents);

  const subject = `Booking confirmed: ${ctx.serviceSummary} on ${ctx.longDate} at ${appointment.startTime}`;
  const preheader = `You're booked for ${ctx.longDate} at ${appointment.startTime}${p.stylistName ? ` with ${p.stylistName}` : ''}. Booking ref ${ctx.reference}.`;

  const html = renderLayout({
    settings,
    clientUrl: p.clientUrl,
    subject,
    preheader,
    eyebrow: 'Booking confirmed',
    heading: `You're booked in, ${greetingName(firstName)}!`,
    intro: `Thank you for booking with ${ctx.business}. Your payment has been received and your appointment is confirmed. Please keep this email for your records.`,
    sections: [
      whenSection(ctx),
      detailsSection(ctx, p),
      `${sectionTitle('Payment receipt')}${moneyTable(
        moneyRow('Total price', rand(appointment.totalPriceCents)) +
          (appointment.isOffPeak ? moneyRow('Includes after-hours surcharge', rand(settings.offPeakSurchargeCents)) : '') +
          credits.map(([label, v]) => moneyRow(label, `– ${rand(v)}`)).join('') +
          moneyRow('Amount paid', rand(paidCents)) +
          moneyDivider +
          moneyRow('Balance due at the salon', rand(balanceCents), { bold: true })
      )}${
        pointsEarned > 0
          ? `<p style="margin:12px 0 0;font-family:${FONT};font-size:13px;color:${BRAND.accentDark};">You've earned <strong>${esc(pointsEarned)} loyalty points</strong> with this booking.</p>`
          : ''
      }`,
      `${sectionTitle('Good to know')}${bulletList(policies)}`,
      `<div style="padding-top:24px;">${manageSection(ctx)}</div>`,
    ],
    footerNote: `You're receiving this because you made a booking with ${ctx.business}. We'll also send you a reminder before your appointment.`,
  });

  const text = joinText([
    `BOOKING CONFIRMED — ${ctx.business}`,
    '',
    `Hi ${greetingName(firstName)},`,
    'Thank you for booking with us. Your payment has been received and your appointment is confirmed.',
    '',
    ...detailsText(ctx, p),
    '',
    'PAYMENT RECEIPT',
    `Total price:              ${rand(appointment.totalPriceCents)}`,
    ...credits.map(([label, v]) => `${label}: -${rand(v)}`),
    `Amount paid:              ${rand(paidCents)}`,
    `Balance due at the salon: ${rand(balanceCents)}`,
    pointsEarned > 0 ? `You've earned ${pointsEarned} loyalty points.` : null,
    '',
    'GOOD TO KNOW',
    ...policies.map((l) => `- ${l}`),
    '',
    manageText(ctx),
    `Add to Google Calendar: ${ctx.calendar}`,
    '',
    textFooter(settings),
  ]);

  return { subject, preheader, html, text };
}
