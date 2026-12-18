import { Router } from 'express';
import { z } from 'zod';
import * as bookingService from '../services/bookingService.js';
import * as paymentsService from '../services/paymentsService.js';
import { getSettings } from '../services/settingsService.js';
import { appointmentsCollection } from '../models/appointments.js';
import { usersCollection } from '../models/users.js';
import { validate } from '../middleware/validate.js';
import { authenticate, optionalAuthenticate, requirePermissionOrStaffSelf } from '../middleware/auth.js';
import { checkoutLimiter, paymentStatusLimiter } from '../middleware/rateLimit.js';
import { PERMISSIONS, ROLES, PAGINATION, ANY_AVAILABLE_EMPLOYEE } from '../config/constants.js';
import { badRequest, forbidden } from '../utils/AppError.js';
import { ObjectId } from 'mongodb';

export const router = Router();

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const idListSchema = z
  .string()
  .min(1)
  .transform((s) => s.split(',').map((v) => v.trim()));

const slotsQuerySchema = z.object({
  serviceIds: idListSchema,
  date: dateSchema,
  employeeId: z.string().optional(),
  // Lets the admin edit modal ask "what's open, pretending this appointment's own current
  // slot doesn't exist" — otherwise editing just the staff/services on an already-booked
  // slot would show that same slot as unavailable against itself.
  excludeAppointmentId: z.string().optional(),
});

router.get('/slots', validate(slotsQuerySchema, 'query'), async (req, res, next) => {
  try {
    const { serviceIds, date, employeeId, excludeAppointmentId } = req.query;
    const slots = await bookingService.listAvailableSlots({ serviceIds, date, employeeId, excludeAppointmentId });
    res.json({ slots });
  } catch (err) {
    next(err);
  }
});

const guestInfoSchema = z.object({
  name: z.string().min(1).max(120),
  email: z.string().email(),
  phone: z.string().min(7).max(20),
});

const createAppointmentSchema = z.object({
  serviceIds: z.array(z.string()).min(1),
  date: dateSchema,
  startTime: timeSchema,
  employeeId: z.string().default(ANY_AVAILABLE_EMPLOYEE),
  notes: z.string().max(1000).nullable().optional(),
  guestInfo: guestInfoSchema.optional(),
  onBehalfOfUserId: z.string().optional(),
});

// Single entry point for both the guest-friendly public wizard and the logged-in
// booking dashboard (§4.3) — identity branches here, in the thin route layer; the
// validation/pricing/creation logic in bookingService never forks by caller.
router.post('/', optionalAuthenticate, checkoutLimiter, validate(createAppointmentSchema), async (req, res, next) => {
  try {
    const isAdmin = req.user?.role === ROLES.ADMIN;
    let userId = null;
    let guestInfo = null;
    let createdByAdminId = null;

    if (isAdmin && req.body.onBehalfOfUserId) {
      // Admin-trusted input, but never taken on faith — a garbage-but-valid-looking id
      // would otherwise create an appointment permanently orphaned from any real
      // customer (invisible in their booking history since it doesn't exist, blank
      // identity everywhere an admin view resolves userId -> name/email).
      const targetUser = await usersCollection().findOne({ _id: new ObjectId(req.body.onBehalfOfUserId), role: ROLES.CUSTOMER });
      if (!targetUser || !targetUser.isActive) throw badRequest('That client account could not be found.');
      userId = req.body.onBehalfOfUserId;
      createdByAdminId = req.user._id;
    } else if (isAdmin && req.body.guestInfo) {
      guestInfo = req.body.guestInfo;
      createdByAdminId = req.user._id;
    } else if (req.user) {
      userId = req.user._id;
    } else if (req.body.guestInfo) {
      // Admin-initiated guest bookings (phone/walk-in clients, handled above) are never
      // affected by this — only the public, unauthenticated checkout path is, and only
      // when an admin has actually turned it off (defaults to allowed).
      const settings = await getSettings();
      if (settings.allowGuestBooking === false) {
        return next(forbidden('Please log in or create an account to book.'));
      }
      guestInfo = req.body.guestInfo;
    } else {
      return next(forbidden('Log in or provide guest contact details to book.'));
    }

    const appointment = await bookingService.createAppointment({
      userId,
      guestInfo,
      employeeId: req.body.employeeId,
      serviceIds: req.body.serviceIds,
      date: req.body.date,
      startTime: req.body.startTime,
      notes: req.body.notes,
      createdByAdminId,
    });
    res.status(201).json({ appointment });
  } catch (err) {
    next(err);
  }
});

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(PAGINATION.MAX_LIMIT).default(PAGINATION.DEFAULT_LIMIT),
  date: dateSchema.optional(),
  status: z.string().optional(),
  employeeId: z.string().optional(),
  serviceId: z.string().optional(),
  clientSearch: z.string().max(200).optional(),
});

router.get('/me', authenticate, validate(listQuerySchema, 'query'), async (req, res, next) => {
  try {
    const { page, pageSize } = req.query;
    const all = await (await appointmentsCollection().find({ userId: req.user._id })).toArray();
    const start = (page - 1) * pageSize;
    res.json({ appointments: all.slice(start, start + pageSize), total: all.length, page, pageSize });
  } catch (err) {
    next(err);
  }
});

// Admin-only full list, filterable/paginated for the appointments table (§4.12). A
// linked staff account also reaches this route (requirePermissionOrStaffSelf) but has
// its `employeeId` filter forced to its own record below, regardless of what the
// `employeeId` query param says — the frontend hides the staff filter for them, but the
// server never trusts that; this is the actual scoping boundary.
router.get('/', authenticate, requirePermissionOrStaffSelf(PERMISSIONS.MANAGE_APPOINTMENTS), validate(listQuerySchema, 'query'), async (req, res, next) => {
  try {
    const { page, pageSize, date, status, serviceId, clientSearch } = req.query;
    const isStaff = req.user.role === ROLES.STAFF;
    const employeeId = isStaff ? req.user.employeeId : req.query.employeeId;
    const filter = {};
    if (date) filter.date = date;
    if (status) filter.status = status;
    if (employeeId) filter.employeeId = new ObjectId(employeeId);
    let all = await (await appointmentsCollection().find(filter)).toArray();

    if (serviceId) {
      all = all.filter((a) => a.serviceIds.some((id) => String(id) === serviceId));
    }

    // A logged-in booking has no name/email of its own (just a userId reference) — a
    // guest booking does (guestInfo). Join the small set of referenced users once rather
    // than a query per appointment; used both for the clientSearch filter below and to
    // attach a display name/email to every returned row (the admin table has no other
    // way to show who a booking is for).
    const userIds = [...new Set(all.filter((a) => a.userId).map((a) => String(a.userId)))];
    const users = userIds.length
      ? await (await usersCollection().find({ _id: { $in: userIds.map((id) => new ObjectId(id)) } })).toArray()
      : [];
    const usersById = new Map(users.map((u) => [String(u._id), u]));
    const identityFor = (a) =>
      a.userId
        ? usersById.get(String(a.userId))
        : { firstName: a.guestInfo?.name, lastName: '', email: a.guestInfo?.email };

    if (clientSearch) {
      const needle = clientSearch.trim().toLowerCase();
      all = all.filter((a) => {
        const identity = identityFor(a);
        if (!identity) return false;
        const haystack = `${identity.firstName || ''} ${identity.lastName || ''} ${identity.email || ''}`.toLowerCase();
        return haystack.includes(needle);
      });
    }

    const start = (page - 1) * pageSize;
    const pageOfAppointments = all.slice(start, start + pageSize).map((a) => {
      const identity = identityFor(a);
      const clientName = identity ? `${identity.firstName || ''} ${identity.lastName || ''}`.trim() : null;
      return { ...a, clientName: clientName || null, clientEmail: identity?.email || null };
    });
    res.json({ appointments: pageOfAppointments, total: all.length, page, pageSize });
  } catch (err) {
    next(err);
  }
});

// IDOR guard (§5.3): fetch first, then confirm the caller owns this appointment or is
// an admin, before returning anything — a customer must never see another customer's
// booking (name/phone/notes) by guessing an id.
router.get('/:id', authenticate, async (req, res, next) => {
  try {
    const appointment = await bookingService.getAppointment(req.params.id);
    const isOwner = appointment.userId && String(appointment.userId) === String(req.user._id);
    if (!isOwner && req.user.role !== ROLES.ADMIN) return next(forbidden());
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

// Powers the booking-confirmation page's post-payment poll — for both a logged-in
// customer AND a guest, so it uses optionalAuthenticate, not authenticate (a guest has no
// account to authenticate with). Before returning the appointment, asks Yoco directly
// whether the payment actually completed (paymentsService.reconcilePendingPayment) — a
// fallback for when the webhook that should have confirmed it was lost, delayed, or
// rejected. Rate limited same as checkout: it makes a real outbound call to Yoco each
// time.
//
// Only blocks a DIFFERENT logged-in user from viewing someone else's booking — it does
// NOT require the owner's own session to still be valid. Found via a real customer whose
// login session was lost returning from Yoco's redirect (no refresh-token cookie came
// back with the browser — a real, separately-tracked bug), which left optionalAuthenticate
// unable to identify them, even though their payment had already been confirmed behind
// the scenes. Treating a missing session the same as an unclaimed guest booking — rather
// than locking the appointment's rightful owner out of their own confirmation page — is
// the same ID-as-bearer-token model payments.js's redirect route already uses (an
// appointment ID isn't guessable ahead of a real checkout).
router.post('/:id/check-payment', optionalAuthenticate, paymentStatusLimiter, async (req, res, next) => {
  try {
    const appointment = await bookingService.getAppointment(req.params.id);
    const isMismatchedLoggedInUser = req.user && req.user.role !== ROLES.ADMIN && String(appointment.userId) !== String(req.user._id);
    if (isMismatchedLoggedInUser) return next(forbidden());

    await paymentsService.reconcilePendingPayment({ appointmentId: appointment._id });
    res.json({ appointment: await bookingService.getAppointment(req.params.id) });
  } catch (err) {
    next(err);
  }
});

const rescheduleSchema = z.object({
  date: dateSchema,
  startTime: timeSchema,
  // Admin-only (bookingService.rescheduleAppointment rejects these from a non-admin) —
  // optional so the existing customer-facing reschedule flow, which never sends them,
  // keeps working unchanged.
  employeeId: z.string().optional(),
  serviceIds: z.array(z.string()).min(1).optional(),
  notes: z.string().max(1000).nullable().optional(),
});

router.post('/:id/reschedule', authenticate, validate(rescheduleSchema), async (req, res, next) => {
  try {
    const appointment = await bookingService.rescheduleAppointment({
      appointmentId: req.params.id,
      date: req.body.date,
      startTime: req.body.startTime,
      employeeId: req.body.employeeId,
      serviceIds: req.body.serviceIds,
      notes: req.body.notes,
      actor: req.user,
    });
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/complete', authenticate, async (req, res, next) => {
  try {
    const appointment = await bookingService.completeAppointment({ appointmentId: req.params.id, actor: req.user });
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});

// Admin-only, and only for a still-unpaid appointment — lets an admin apply the same
// "unpaid = not a real booking" deletion the 5-hour cron sweep applies automatically
// (bookingService.deleteUnpaidAppointment), without waiting out the rest of the window.
router.delete('/:id', authenticate, async (req, res, next) => {
  try {
    await bookingService.deleteUnpaidAppointment({ appointmentId: req.params.id, actor: req.user });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

const cancelSchema = z.object({ reason: z.string().max(500).nullable().optional() });

router.post('/:id/cancel', authenticate, validate(cancelSchema), async (req, res, next) => {
  try {
    const appointment = await bookingService.cancelAppointment({
      appointmentId: req.params.id,
      actor: req.user,
      reason: req.body.reason,
    });
    res.json({ appointment });
  } catch (err) {
    next(err);
  }
});
