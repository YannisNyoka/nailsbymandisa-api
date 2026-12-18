// Branded gift-card email. Sent to the purchaser and, when it's a gift, to the recipient —
// each gets wording written for them (a receipt for the buyer, a "you've received a gift"
// for the recipient). Pure function, same contract as appointmentEmails.js.
import {
  BRAND,
  FONT,
  esc,
  rand,
  cleanSiteUrl,
  button,
  detailRow,
  detailTable,
  sectionTitle,
  bulletList,
  highlightCard,
  renderLayout,
  textFooter,
} from './layout.js';

/**
 * @param {object} p
 * @param {object} p.giftCard   activated gift-card document
 * @param {'purchaser'|'recipient'} p.audience
 * @param {object} p.settings   salon settings document
 * @param {string} p.clientUrl  public site URL
 */
export function buildGiftCardEmail({ giftCard, audience, settings, clientUrl }) {
  const business = settings.businessName || 'NailsByMandisa';
  const site = cleanSiteUrl(clientUrl);
  const amount = rand(giftCard.balanceCents);
  const isGift = audience === 'recipient';
  const sentToSomeoneElse = !isGift && giftCard.recipientEmail && giftCard.recipientEmail !== giftCard.purchaserEmail;
  const bookUrl = `${site}/book`;

  const howToUse = [
    `Book any service online at ${site.replace(/^https?:\/\//, '')}/book.`,
    'At checkout, enter your gift card code to pay your booking deposit with it.',
    'Any value left on the card stays on it for your next booking.',
    'Keep this code safe — anyone who has it can use the balance.',
  ];

  const subject = isGift ? `You've received a ${amount} ${business} gift card` : `Your ${business} gift card — ${amount}`;
  const preheader = isGift
    ? `Someone special sent you a ${amount} gift card. Your code is inside.`
    : `Thank you for your purchase. Your ${amount} gift card code is inside.`;

  const heading = isGift ? "You've received a gift!" : 'Thank you for your purchase';
  const intro = isGift
    ? `Someone thought of you and sent you a ${business} gift card worth ${amount}. Treat yourself to some fresh nails — your code and how to use it are below.`
    : sentToSomeoneElse
      ? `Your ${amount} gift card is ready. We've also emailed it to ${giftCard.recipientEmail}. Here's your copy and receipt.`
      : `Your ${amount} gift card is ready to use. Here's your code and receipt.`;

  const codeCard = highlightCard({
    eyebrow: 'Gift card code',
    title: giftCard.code,
    titleStyle: `font-family:${FONT};font-weight:bold;font-size:28px;letter-spacing:0.18em;`,
    subtitle: `Value: ${amount}`,
  });

  const receipt = isGift
    ? ''
    : `${sectionTitle('Receipt')}${detailTable(
        detailRow('Gift card value', esc(amount)) +
          detailRow('Amount paid', esc(rand(giftCard.initialAmountCents))) +
          detailRow('Purchased', esc(new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Johannesburg' }).format(giftCard.updatedAt || giftCard.createdAt || new Date()))) +
          (sentToSomeoneElse ? detailRow('Sent to', esc(giftCard.recipientEmail)) : '')
      )}`;

  const html = renderLayout({
    settings,
    clientUrl,
    subject,
    preheader,
    eyebrow: isGift ? 'A gift for you' : 'Gift card purchase',
    heading,
    intro,
    sections: [
      `${codeCard}<div style="padding-top:14px;text-align:center;">${button(bookUrl, 'Book an appointment')}</div>`,
      receipt,
      `${sectionTitle('How to use it')}${bulletList(howToUse)}`,
      `<p style="margin:24px 0 0;font-family:${FONT};font-size:14px;line-height:1.6;color:${BRAND.muted};">Questions? Reply to this email or contact us on ${esc(settings.contact?.whatsapp || settings.contact?.phone || '')}.</p>`,
    ],
    footerNote: isGift
      ? `You're receiving this because someone bought you a ${business} gift card.`
      : `You're receiving this because you bought a gift card from ${business}.`,
  });

  const text = [
    `${isGift ? 'A GIFT FOR YOU' : 'GIFT CARD PURCHASE'} — ${business}`,
    '',
    intro,
    '',
    `Gift card code: ${giftCard.code}`,
    `Value:          ${amount}`,
    ...(isGift ? [] : ['', 'RECEIPT', `Amount paid: ${rand(giftCard.initialAmountCents)}`, ...(sentToSomeoneElse ? [`Sent to: ${giftCard.recipientEmail}`] : [])]),
    '',
    'HOW TO USE IT',
    ...howToUse.map((l) => `- ${l}`),
    '',
    `Book now: ${bookUrl}`,
    '',
    textFooter(settings),
  ].join('\n');

  return { subject, preheader, html, text };
}
