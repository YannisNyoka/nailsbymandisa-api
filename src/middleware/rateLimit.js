import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { isTest } from '../config/env.js';
import { logger } from '../config/logger.js';

// §5.5 — every endpoint that costs money, sends a message, or touches auth must be
// rate-limited. Build one of these per route group with limits sized to that route,
// rather than one blanket limiter for the whole app.
//
// Month-end incident (200+ simultaneous bookings): every limiter here used to be keyed
// on IP alone. South African mobile networks put many subscribers behind one shared
// public IP (carrier-grade NAT), so a crowd of real, unrelated customers shared a single
// bucket — logins with correct passwords and payments got "Too many requests". Limiters
// are now keyed on whatever actually identifies the *actor* (account, appointment,
// session, login email), with IP only as a fallback and with ceilings sized for a shared
// IP, not a single person.

const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 32);

const ipKey = (req) => `ip:${req.ip}`;
const userOrIpKey = (req) => (req.user?._id ? `user:${req.user._id}` : ipKey(req));

export function makeLimiter({
  windowMs,
  max,
  name,
  keyGenerator,
  skipSuccessfulRequests = false,
  message = 'Too many requests, please try again later.',
}) {
  return rateLimit({
    windowMs,
    max,
    keyGenerator,
    skipSuccessfulRequests,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => isTest,
    // Logged so a future spike can be diagnosed from the Render logs: if many unrelated
    // customers show the same `ip`, the proxy chain (trust proxy / X-Forwarded-For) is
    // collapsing clients together and TRUST_PROXY needs adjusting.
    handler: (req, res, _next, options) => {
      logger.warn(
        {
          limiter: name,
          key: options.keyGenerator ? options.keyGenerator(req, res) : ipKey(req),
          ip: req.ip,
          xff: req.headers['x-forwarded-for'],
          path: req.originalUrl,
        },
        'Rate limit hit'
      );
      res.status(options.statusCode).json({ error: { message, code: 'RATE_LIMITED' } });
    },
  });
}

// --- Auth -----------------------------------------------------------------------------

// Login — two layers, and only *failed* attempts count toward either
// (skipSuccessfulRequests), so a person typing the right password is never blocked:
//  1. per account: 10 failed attempts / 15 min on one email — the real brute-force guard,
//     and it holds no matter how many IPs an attacker rotates through.
//  2. per IP: a much higher ceiling against credential-stuffing across many accounts,
//     sized so a shared mobile-network IP full of real customers doesn't trip it.
export const loginAccountLimiter = makeLimiter({
  name: 'login-account',
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    return email ? `login:${hash(email)}` : ipKey(req);
  },
  message: 'Too many failed sign-in attempts for this account. Please wait 15 minutes or reset your password.',
});
export const loginIpLimiter = makeLimiter({
  name: 'login-ip',
  windowMs: 15 * 60 * 1000,
  max: 100,
  skipSuccessfulRequests: true,
  keyGenerator: ipKey,
});

// Registration has no account to key on yet — per IP, sized for a shared IP.
export const registerLimiter = makeLimiter({
  name: 'register',
  windowMs: 15 * 60 * 1000,
  max: 40,
  keyGenerator: ipKey,
});

// Change-password always runs after authenticate(), so it's per account.
export const authLimiter = makeLimiter({
  name: 'auth-account',
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: userOrIpKey,
});

// Refresh is called silently on every app load / token expiry — keyed on the session's
// own refresh token (hashed, never stored raw), so one person's tabs can't exhaust anyone
// else's budget. Refresh tokens are long random values, so guessing them is infeasible
// regardless; the per-IP layer is only a loose backstop against hammering.
export const refreshLimiter = makeLimiter({
  name: 'refresh-session',
  windowMs: 15 * 60 * 1000,
  max: 120,
  keyGenerator: (req) => {
    const token = req.body?.refreshToken;
    return typeof token === 'string' && token ? `refresh:${hash(token)}` : ipKey(req);
  },
});
export const refreshIpLimiter = makeLimiter({
  name: 'refresh-ip',
  windowMs: 15 * 60 * 1000,
  max: 2000,
  keyGenerator: ipKey,
});

export const passwordResetLimiter = makeLimiter({
  name: 'password-reset',
  windowMs: 60 * 60 * 1000,
  max: 5,
  // Request: per email address. Confirm: per reset token. Never a shared IP.
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (email) return `reset:${hash(email)}`;
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    return token ? `reset-token:${hash(token)}` : ipKey(req);
  },
});

// --- Booking & payment ----------------------------------------------------------------

// Creating a booking / starting checkout / buying a gift card. Mounted after
// optionalAuthenticate, so a signed-in customer gets their own bucket; guests fall back
// to IP with a higher ceiling because many of them can share one mobile-network IP.
export const checkoutLimiter = makeLimiter({
  name: 'checkout',
  windowMs: 15 * 60 * 1000,
  max: (req) => (req.user ? 30 : 150),
  keyGenerator: userOrIpKey,
});

// Payment-status checks (the confirmation page's poll, Yoco's success redirect) are not
// "spend money" actions and used to share checkoutLimiter — a customer's own redirect +
// polling ate into the budget they needed for the payment itself. Keyed per appointment,
// so it never collides with anyone else's booking.
export const paymentStatusLimiter = makeLimiter({
  name: 'payment-status',
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: (req) => `appt:${req.params.appointmentId ?? req.params.id ?? ''}:${req.ip}`,
});

export const codeValidationLimiter = makeLimiter({
  name: 'code-validation',
  windowMs: 15 * 60 * 1000,
  max: (req) => (req.user ? 30 : 100),
  keyGenerator: userOrIpKey,
});

// --- Other ----------------------------------------------------------------------------

export const messagingLimiter = makeLimiter({ name: 'messaging', windowMs: 60 * 60 * 1000, max: 20, keyGenerator: userOrIpKey });
export const uploadLimiter = makeLimiter({ name: 'upload', windowMs: 15 * 60 * 1000, max: 30, keyGenerator: userOrIpKey });
// Public, unauthenticated, and triggers a real outbound email — sized to block a spam
// bot hammering the form (a real visitor submits this once, maybe twice), with some
// headroom for a shared mobile IP.
export const contactLimiter = makeLimiter({ name: 'contact', windowMs: 60 * 60 * 1000, max: 15, keyGenerator: ipKey });
// The reminders workflow calls this at most hourly — a generous ceiling, just to blunt
// brute-forcing CRON_SECRET rather than to accommodate legitimate retries.
export const cronLimiter = makeLimiter({ name: 'cron', windowMs: 15 * 60 * 1000, max: 20, keyGenerator: ipKey });
