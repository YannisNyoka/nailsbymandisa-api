import { ObjectId } from 'mongodb';
import { appointmentsCollection } from '../models/appointments.js';
import { usersCollection } from '../models/users.js';
import { servicesCollection } from '../models/services.js';
import { employeesCollection } from '../models/employees.js';
import { buildAppointmentReminderEmail } from '../emails/appointmentEmails.js';
import { paymentsCollection } from '../models/payments.js';
import { APPOINTMENT_STATUS } from '../config/constants.js';
import { getSettings } from './settingsService.js';
import { sendMail } from '../config/mailer.js';
import { logActivity } from './activityLogService.js';
import { toInstant, hoursBetween } from '../utils/businessTime.js';
import { env } from '../config/env.js';

// Appointment reminder emails, timed close to the appointment (owner-configurable via
// SETTINGS.reminderHoursBefore, default 24h — no admin UI for it yet, same as the other
// policy numbers in this file; PATCH /api/settings directly for now).
//
// Triggered by an external scheduled job (routes/cron.js +
// .github/workflows/reminders.yml), not an in-process timer — Render's free tier spins
// the API down when idle, so a setInterval/node-cron loop inside the process wouldn't
// reliably fire on schedule. An external HTTP call both wakes the dyno and drives the
// timing.
//
// Idempotent via `reminderSentAt`: safe to call as often as the scheduler likes, and
// safe to call late (e.g. after a stretch the dyno was asleep) — anything that's crossed
// the threshold and hasn't been reminded yet goes out exactly once, whenever this next runs.
export async function sendDueReminders() {
  const settings = await getSettings();
  const hoursBefore = settings.reminderHoursBefore ?? 24;
  const now = new Date();

  // Cheap candidate set from Mongo (confirmed, never reminded); the precise "due within
  // hoursBefore, not already past" cut is computed in JS via toInstant/hoursBetween —
  // same full-scan-then-reduce style used throughout this codebase (see adminService.js).
  const candidates = await (
    await appointmentsCollection().find({ status: APPOINTMENT_STATUS.CONFIRMED, reminderSentAt: null })
  ).toArray();

  const due = candidates.filter((a) => {
    const hoursUntil = hoursBetween(now, toInstant(a.date, a.startTime));
    return hoursUntil > 0 && hoursUntil <= hoursBefore;
  });

  if (due.length === 0) return { sent: 0 };

  const userIds = [...new Set(due.filter((a) => a.userId).map((a) => String(a.userId)))];
  const serviceIds = [...new Set(due.flatMap((a) => a.serviceIds.map(String)))];
  const employeeIds = [...new Set(due.filter((a) => a.employeeId).map((a) => String(a.employeeId)))];
  const byIds = async (collection, ids) =>
    ids.length ? (await collection.find({ _id: { $in: ids.map((id) => new ObjectId(id)) } })).toArray() : [];
  // Payments let the email show the true balance (e.g. zero after a full in-salon payment).
  const paymentIds = [...new Set(due.filter((a) => a.paymentId).map((a) => String(a.paymentId)))];
  const [users, services, employees, payments] = await Promise.all([
    byIds(usersCollection(), userIds),
    byIds(servicesCollection(), serviceIds),
    byIds(employeesCollection(), employeeIds),
    byIds(paymentsCollection(), paymentIds),
  ]);
  const usersById = new Map(users.map((u) => [String(u._id), u]));
  const servicesById = new Map(services.map((s) => [String(s._id), s]));
  const employeesById = new Map(employees.map((e) => [String(e._id), e]));
  const paymentsById = new Map(payments.map((p) => [String(p._id), p]));

  let sent = 0;
  for (const appointment of due) {
    // Claim it first (atomic, guarded on reminderSentAt still being null) — if two runs
    // ever overlap, only one wins the claim and only one email goes out.
    // eslint-disable-next-line no-await-in-loop -- bounded by how many appointments are due this run, not a collection-wide scan
    const claimed = await appointmentsCollection().findOneAndUpdate(
      { _id: appointment._id, reminderSentAt: null },
      { $set: { reminderSentAt: now } }
    );
    if (!claimed) continue;

    const isGuest = !appointment.userId;
    const identity = isGuest ? appointment.guestInfo : usersById.get(String(appointment.userId));
    const to = identity?.email;
    if (!to) continue;
    const firstName = isGuest ? identity.name : identity.firstName;

    const email = buildAppointmentReminderEmail({
      appointment,
      firstName,
      services: appointment.serviceIds.map((id) => servicesById.get(String(id))).filter(Boolean),
      stylistName: employeesById.get(String(appointment.employeeId))?.name ?? null,
      settings,
      startsAt: toInstant(appointment.date, appointment.startTime),
      isGuest,
      clientUrl: env.CLIENT_URL,
      payment: appointment.paymentId ? paymentsById.get(String(appointment.paymentId)) ?? null : null,
    });

    // eslint-disable-next-line no-await-in-loop -- see above
    await sendMail({
      to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      // Replies reach the salon inbox rather than the sending address.
      replyTo: settings.contact?.email || undefined,
    });
    sent += 1;
  }

  if (sent > 0) {
    await logActivity({ type: 'reminders_sent', message: `Sent ${sent} appointment reminder email${sent === 1 ? '' : 's'}.` });
  }

  return { sent };
}
