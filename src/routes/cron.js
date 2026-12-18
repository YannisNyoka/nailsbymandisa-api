import crypto from 'node:crypto';
import { Router } from 'express';
import * as remindersService from '../services/remindersService.js';
import * as bookingService from '../services/bookingService.js';
import * as paymentsService from '../services/paymentsService.js';
import { env } from '../config/env.js';
import { unauthorized } from '../utils/AppError.js';
import { cronLimiter } from '../middleware/rateLimit.js';
import { runScheduledJobs } from '../jobs/scheduler.js';

export const router = Router();

// Authenticates a scheduled job (.github/workflows/scheduled-jobs.yml), not a person — a
// shared secret in a header, timing-safe compared, same pattern as the Yoco webhook
// signature check (config/yocoClient.js). Deliberately outside the admin JWT/permission
// system: there's no logged-in user driving this, just an external cron call.
function requireCronSecret(req, res, next) {
  const provided = req.headers['x-cron-secret'];
  if (typeof provided !== 'string') return next(unauthorized());
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(env.CRON_SECRET);
  const valid = providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
  if (!valid) return next(unauthorized());
  next();
}

// All four jobs in their safe order (jobs/scheduler.js) — what the external trigger
// (.github/workflows/scheduled-jobs.yml) calls, so it's one request per run. Each job's
// own failure is reported in the body rather than failing the whole call; a 500 here
// means the pass itself couldn't run.
router.post('/run-all', cronLimiter, requireCronSecret, async (req, res, next) => {
  try {
    res.json(await runScheduledJobs());
  } catch (err) {
    next(err);
  }
});

router.post('/reminders', cronLimiter, requireCronSecret, async (req, res, next) => {
  try {
    res.json(await remindersService.sendDueReminders());
  } catch (err) {
    next(err);
  }
});

// A pending_payment appointment never blocks its slot for anyone else — this is pure
// hygiene, formally cancelling abandoned never-paid appointments so they stop showing up
// as "awaiting payment" in the customer's and admin's booking lists.
router.post('/expire-unpaid-appointments', cronLimiter, requireCronSecret, async (req, res, next) => {
  try {
    res.json(await bookingService.expireDueUnpaidAppointments());
  } catch (err) {
    next(err);
  }
});

// Flips a confirmed appointment to 'completed' once its slot has ended — nothing else in
// the app ever does this (see bookingService.js's completeDuePastAppointments), so
// without this job admin "completed" stats and the customer "book again" shortcut would
// never see anything in that status.
router.post('/complete-past-appointments', cronLimiter, requireCronSecret, async (req, res, next) => {
  try {
    res.json(await bookingService.completeDuePastAppointments());
  } catch (err) {
    next(err);
  }
});

// Checks every currently pending_payment appointment directly against Yoco and confirms
// any that actually completed — the same fallback paymentsService.reconcilePendingPayment
// already runs when a customer's own browser polls the confirmation page, but run here on
// a schedule so a genuinely-paid booking still gets confirmed even if nobody's browser is
// around to ask. Runs every few minutes (jobs/scheduler.js, plus run-all above)
// — comfortably inside expire-unpaid-appointments' 5-hour deletion window — so a
// genuinely-paid booking has every chance to get confirmed well before that job would
// otherwise delete it as abandoned.
router.post('/reconcile-pending-payments', cronLimiter, requireCronSecret, async (req, res, next) => {
  try {
    res.json(await paymentsService.reconcileAllPendingPayments());
  } catch (err) {
    next(err);
  }
});
