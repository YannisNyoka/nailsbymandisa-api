import * as remindersService from '../services/remindersService.js';
import * as bookingService from '../services/bookingService.js';
import * as paymentsService from '../services/paymentsService.js';
import { logger } from '../config/logger.js';

// In-process scheduler for the four periodic jobs (also exposed as POST /api/cron/* for
// the external GitHub Actions trigger, .github/workflows/scheduled-jobs.yml).
//
// Why both: these jobs used to depend solely on external GitHub workflows that were never
// actually added to the repo, so reminders, unpaid-booking cleanup, auto-completion and
// payment reconciliation silently never ran. Running them inside the API whenever it's
// awake needs no outside setup at all; the external trigger remains for Render's free
// tier, where the server sleeps when idle and needs a request to wake it.
//
// Every job is safe to run concurrently/twice — reminders atomically claim each
// appointment before emailing, and the others only act on documents still in the state
// they're looking for — so this and the external trigger can overlap without harm.
//
// Order matters: reconcile first (confirm any booking that was actually paid), then
// expire (delete abandoned unpaid ones) — so a paid booking can never be expired before
// its payment is picked up.
export const JOBS = [
  { name: 'reconcile-pending-payments', run: () => paymentsService.reconcileAllPendingPayments() },
  { name: 'expire-unpaid-appointments', run: () => bookingService.expireDueUnpaidAppointments() },
  { name: 'complete-past-appointments', run: () => bookingService.completeDuePastAppointments() },
  { name: 'reminders', run: () => remindersService.sendDueReminders() },
];

let running = false;

// Runs every job once, in order. One job failing (e.g. Yoco briefly unreachable) never
// stops the others. Skips if a previous pass is still going.
export async function runScheduledJobs({ jobs = JOBS } = {}) {
  if (running) {
    logger.warn('Scheduled jobs: previous pass still running, skipping this one');
    return { skipped: true };
  }
  running = true;
  const results = {};
  try {
    for (const job of jobs) {
      try {
        // eslint-disable-next-line no-await-in-loop -- deliberately sequential (see order note above)
        results[job.name] = { ok: true, result: await job.run() };
      } catch (err) {
        logger.error({ err, job: job.name }, 'Scheduled job failed');
        results[job.name] = { ok: false, error: err.message };
      }
    }
  } finally {
    running = false;
  }
  logger.info({ results }, 'Scheduled jobs pass complete');
  return results;
}

let timer = null;

// Starts the repeating timer. The first pass runs shortly after startup (not instantly,
// so it doesn't compete with the server warming up) — which also means a freshly woken
// free-tier server catches up right away.
export function startScheduler({ intervalMs, firstRunDelayMs = 20_000 }) {
  if (timer) return;
  const tick = () => runScheduledJobs().catch((err) => logger.error({ err }, 'Scheduled jobs pass crashed'));
  const first = setTimeout(tick, firstRunDelayMs);
  first.unref?.();
  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  logger.info({ intervalMinutes: intervalMs / 60_000 }, 'In-process job scheduler started');
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
