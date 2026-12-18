import { ObjectId } from 'mongodb';
import { appointmentsCollection } from '../models/appointments.js';
import { paymentsCollection } from '../models/payments.js';
import { loyaltyAccountsCollection } from '../models/loyaltyAccounts.js';
import { servicesCollection } from '../models/services.js';
import { employeesCollection } from '../models/employees.js';
import { usersCollection, toPublicUser, PUBLIC_PROJECTION } from '../models/users.js';
import { ROLES, APPOINTMENT_STATUS, PAYMENT_STATUS, PAYMENT_PURPOSE, PAGINATION } from '../config/constants.js';
import {
  todayDateString,
  dateStringFor,
  lastNDateStrings,
  currentWeekDateStrings,
  currentMonthDateStrings,
  periodRangeSoFar,
  sameStretchRangeSoFar,
  toInstant,
} from '../utils/businessTime.js';
import { badRequest, notFound } from '../utils/AppError.js';
import { listActivity } from './activityLogService.js';

const PAID_STATUSES = [PAYMENT_STATUS.PAID, PAYMENT_STATUS.PARTIALLY_REFUNDED, PAYMENT_STATUS.REFUNDED];
const ACTIVE_STATUSES = [APPOINTMENT_STATUS.PENDING_PAYMENT, APPOINTMENT_STATUS.CONFIRMED];
const netCents = (p) => p.amountCents - p.refundedAmountCents;

// ---------------------------------------------------------------------------------------
// Query helpers.
//
// Every report below used to load whole collections (every appointment, payment and
// client ever) and filter them in application code. With the API and database in
// different regions that meant shipping the entire history over the network on every
// dashboard view, getting slower every month. Reports now ask MongoDB only for the date
// window they display, only the fields they read (projections), and let it count where a
// number is all that's needed — backed by the status/date indexes in models/*.js.
// ---------------------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

const PAYMENT_PROJECTION = {
  projection: { amountCents: 1, refundedAmountCents: 1, purpose: 1, createdAt: 1, appointmentId: 1, status: 1 },
};
const APPOINTMENT_PROJECTION = {
  projection: { date: 1, status: 1, serviceIds: 1, employeeId: 1, userId: 1 },
};

// Shared by every windowed report below — `range` is either a plain day-count (a rolling
// window of that many days ending today, as this app has always done) or the literal
// 'week'/'month' for calendar-aligned boundaries instead (this Monday through today, or
// the 1st of this calendar month through today) — see routes/admin.js's rangeSchema for
// where that string reaches here from the query param.
function dateStringsForRange(range) {
  if (range === 'week') return currentWeekDateStrings();
  if (range === 'month') return currentMonthDateStrings();
  return lastNDateStrings(range);
}

// First/last 'YYYY-MM-DD' of a contiguous list of business-tz date strings.
function boundsOf(dateStrings) {
  const sorted = [...dateStrings].sort();
  return { start: sorted[0], end: sorted[sorted.length - 1] };
}

// Business-tz calendar days [start, end] -> the real instants bounding them, for querying
// Date fields such as createdAt.
function instantWindow(start, end) {
  return { $gte: toInstant(start, '00:00'), $lt: new Date(toInstant(end, '00:00').getTime() + DAY_MS) };
}

// IDs of one staff member's appointments — used to scope revenue to their own bookings.
async function appointmentIdsForEmployee(employeeObjectId) {
  const docs = await (await appointmentsCollection().find({ employeeId: employeeObjectId }, { projection: { _id: 1 } })).toArray();
  return docs.map((a) => a._id);
}

// Paid payments, optionally limited to a business-tz date window [start, end] and/or to a
// set of appointment IDs. The window is applied in the query (indexed) and re-checked in
// code with dateStringFor, so a payment's day is always judged in business time.
async function loadPaidPayments({ start, end, appointmentIds } = {}) {
  const filter = { status: { $in: PAID_STATUSES } };
  if (start) filter.createdAt = instantWindow(start, end);
  if (appointmentIds) filter.appointmentId = { $in: appointmentIds };
  const payments = await (await paymentsCollection().find(filter, PAYMENT_PROJECTION)).toArray();
  if (!start) return payments;
  return payments.filter((p) => {
    const d = dateStringFor(p.createdAt);
    return d >= start && d <= end;
  });
}

// Appointments whose `date` falls in [start, end], with optional extra filter fields.
async function loadAppointmentsInRange({ start, end, extra = {} }) {
  return (await appointmentsCollection().find({ ...extra, date: { $gte: start, $lte: end } }, APPOINTMENT_PROJECTION)).toArray();
}

async function loadLoyaltyStats() {
  const accounts = await (await loyaltyAccountsCollection().find({}, { projection: { pointsBalance: 1 } })).toArray();
  return {
    loyaltyMemberCount: accounts.length,
    avgLoyaltyPoints: accounts.length ? Math.round(accounts.reduce((sum, a) => sum + a.pointsBalance, 0) / accounts.length) : null,
  };
}

const sumNet = (payments) => payments.reduce((sum, p) => sum + netCents(p), 0);
const sumNetFor = (payments, purpose) => sumNet(payments.filter((p) => p.purpose === purpose));

// §4.12 admin overview — the always-visible dashboard glance.
// `employeeId` scopes every figure to one staff member's own bookings/revenue — used for
// the staff-facing overview (§ staff-scoped admin access), which must never show
// salon-wide numbers or other staff/clients' activity to a non-admin.
export async function getOverviewStats({ employeeId } = {}) {
  const today = todayDateString();
  const employeeObjectId = employeeId ? new ObjectId(employeeId) : null;
  const scope = employeeObjectId ? { employeeId: employeeObjectId } : {};
  const countAppointments = (filter) => appointmentsCollection().countDocuments({ ...scope, ...filter });

  const [
    appointmentsToday,
    upcomingConfirmed,
    pendingPayment,
    cancellationsCount,
    noShowsCount,
    completedCount,
    paidPayments,
    clientCount,
    recentActivity,
    loyalty,
  ] = await Promise.all([
    countAppointments({ date: today, status: { $in: ACTIVE_STATUSES } }),
    countAppointments({ date: { $gte: today }, status: APPOINTMENT_STATUS.CONFIRMED }),
    countAppointments({ status: APPOINTMENT_STATUS.PENDING_PAYMENT }),
    countAppointments({ status: APPOINTMENT_STATUS.CANCELLED }),
    countAppointments({ status: APPOINTMENT_STATUS.NO_SHOW }),
    countAppointments({ status: APPOINTMENT_STATUS.COMPLETED }),
    // Revenue is salon financial data — never even loaded for a staff-scoped caller (the
    // fields are withheld from the response below either way).
    employeeObjectId ? Promise.resolve([]) : loadPaidPayments(),
    employeeObjectId ? Promise.resolve(null) : usersCollection().countDocuments({ role: ROLES.CUSTOMER }),
    employeeObjectId ? Promise.resolve({ entries: [] }) : listActivity({ page: 1, pageSize: 10 }),
    // Salon-wide membership data, not meaningful scoped to one staff member's own clients.
    employeeObjectId ? Promise.resolve({ loyaltyMemberCount: null, avgLoyaltyPoints: null }) : loadLoyaltyStats(),
  ]);

  const netRevenueCents = sumNet(paidPayments);

  // "Today" is always a 1-day rolling window; "week"/"month" are calendar-aligned (Monday
  // through today, and the 1st of the month through today) rather than a rolling 7/30-day
  // lookback — explicit business decision, matching the same "week"/"month" range values
  // Business Analytics accepts (dateStringsForRange above).
  const todayWindow = new Set(lastNDateStrings(1));
  const weekWindow = new Set(currentWeekDateStrings());
  const monthWindow = new Set(currentMonthDateStrings());
  const revenueInWindow = (window) => sumNet(paidPayments.filter((p) => window.has(dateStringFor(p.createdAt))));

  // Out of every booking that actually reached a final outcome (completed, cancelled or
  // a no-show) — still-pending/upcoming ones aren't a "miss" yet, so they're excluded
  // rather than silently dragging the rate down while they're still on the calendar.
  const finishedCount = completedCount + cancellationsCount + noShowsCount;
  const completionRate = finishedCount > 0 ? Math.round((completedCount / finishedCount) * 100) : null;

  const avgBookingValueCents = paidPayments.length > 0 ? Math.round(netRevenueCents / paidPayments.length) : 0;

  return {
    appointmentsToday,
    upcomingConfirmed,
    pendingPayment,
    unpaidBookings: pendingPayment,
    clientCount,
    // Revenue is salon financial data, not staff-facing operational info — withheld
    // entirely for a staff-scoped caller (not just narrowed to their own bookings), so
    // it's never in the response at all, not just hidden by the admin UI.
    netRevenueCents: employeeObjectId ? null : netRevenueCents,
    revenueTodayCents: employeeObjectId ? null : revenueInWindow(todayWindow),
    revenueWeekCents: employeeObjectId ? null : revenueInWindow(weekWindow),
    revenueMonthCents: employeeObjectId ? null : revenueInWindow(monthWindow),
    revenueBreakdown: employeeObjectId
      ? null
      : {
          bookingDepositCents: sumNetFor(paidPayments, PAYMENT_PURPOSE.BOOKING_DEPOSIT),
          giftCardPurchaseCents: sumNetFor(paidPayments, PAYMENT_PURPOSE.GIFT_CARD_PURCHASE),
        },
    avgBookingValueCents: employeeObjectId ? null : avgBookingValueCents,
    cancellationsCount,
    noShowsCount,
    completedCount,
    completionRate,
    loyaltyMemberCount: loyalty.loyaltyMemberCount,
    avgLoyaltyPoints: loyalty.avgLoyaltyPoints,
    recentActivity: recentActivity.entries,
  };
}

// Dedicated "Business Analytics" page (a single adjustable date range driving every
// figure at once, matching how the salon owner asked for it) — getOverviewStats above
// stays fixed-window (today/week/month) for the always-visible dashboard glance, this is
// the deliberately re-windowable counterpart everything on that page is built from.
export async function getBusinessSummary({ range = 30, employeeId } = {}) {
  const today = todayDateString();
  const { start, end } = boundsOf(dateStringsForRange(range));
  const employeeObjectId = employeeId ? new ObjectId(employeeId) : null;
  const scope = employeeObjectId ? { employeeId: employeeObjectId } : {};

  const [inWindow, bookingsToday, paidInWindow, totalClients, newClientsInWindow, loyalty] = await Promise.all([
    loadAppointmentsInRange({ start, end, extra: scope }),
    appointmentsCollection().countDocuments({ ...scope, date: today, status: { $in: ACTIVE_STATUSES } }),
    employeeObjectId ? Promise.resolve([]) : loadPaidPayments({ start, end }),
    employeeObjectId ? Promise.resolve(null) : usersCollection().countDocuments({ role: ROLES.CUSTOMER }),
    employeeObjectId
      ? Promise.resolve(null)
      : (async () =>
          (
            await (
              await usersCollection().find({ role: ROLES.CUSTOMER, createdAt: instantWindow(start, end) }, { projection: { createdAt: 1 } })
            ).toArray()
          ).filter((c) => {
            const d = dateStringFor(c.createdAt);
            return d >= start && d <= end;
          }).length)(),
    employeeObjectId ? Promise.resolve({ loyaltyMemberCount: null, avgLoyaltyPoints: null }) : loadLoyaltyStats(),
  ]);

  const countStatus = (status) => inWindow.filter((a) => a.status === status).length;
  const bookingsInWindow = inWindow.filter((a) => a.status !== APPOINTMENT_STATUS.CANCELLED).length;
  const completedCount = countStatus(APPOINTMENT_STATUS.COMPLETED);
  const cancelledCount = countStatus(APPOINTMENT_STATUS.CANCELLED);
  const noShowsCount = countStatus(APPOINTMENT_STATUS.NO_SHOW);
  const upcomingCount = inWindow.filter((a) => ACTIVE_STATUSES.includes(a.status)).length;
  const finishedCount = completedCount + cancelledCount + noShowsCount;
  const completionRate = finishedCount > 0 ? Math.round((completedCount / finishedCount) * 100) : null;

  return {
    range,
    // Revenue is salon financial data, not staff-facing operational info — withheld
    // entirely for a staff-scoped caller (not just narrowed to their own bookings), so
    // it's never in the response at all, not just hidden by the admin UI.
    combinedRevenueCents: employeeObjectId ? null : sumNet(paidInWindow),
    revenueBreakdown: employeeObjectId
      ? null
      : {
          bookingDepositCents: sumNetFor(paidInWindow, PAYMENT_PURPOSE.BOOKING_DEPOSIT),
          giftCardPurchaseCents: sumNetFor(paidInWindow, PAYMENT_PURPOSE.GIFT_CARD_PURCHASE),
        },
    bookingsToday,
    bookingsInWindow,
    completedCount,
    cancelledCount,
    noShowsCount,
    upcomingCount,
    completionRate,
    totalClients,
    newClientsInWindow,
    loyaltyMemberCount: loyalty.loyaltyMemberCount,
    avgLoyaltyPoints: loyalty.avgLoyaltyPoints,
  };
}

const GROWTH_UNITS = new Set(['week', 'month', 'year']);

// "Business Growth" panel — period-over-period comparison (this week/month/year so far
// vs. the same elapsed stretch of the previous one — an apples-to-apples read even
// mid-period, since the current period is never complete yet — plus that previous
// period's full total for extra context) and an 8-period trend for revenue, bookings
// and new customers. Admin-only (never staff-scoped, unlike getBusinessSummary above) —
// revenue is salon financial data staff never see, and nothing has asked for a
// staff-scoped read of the other two either, so the whole panel is kept simple as one
// admin-only endpoint rather than partially withholding fields.
export async function getBusinessGrowth({ unit = 'week' } = {}) {
  if (!GROWTH_UNITS.has(unit)) throw badRequest(`Unknown growth unit: ${unit}`);

  // Everything this panel reads lies between the start of the oldest trend period (7
  // periods ago) and today — only that span is loaded.
  const start = periodRangeSoFar(unit, 7).start;
  const end = periodRangeSoFar(unit, 0).end;

  const [appointments, paidPayments, customers] = await Promise.all([
    loadAppointmentsInRange({ start, end, extra: { status: { $nin: [APPOINTMENT_STATUS.CANCELLED] } } }),
    loadPaidPayments({ start, end }),
    (async () =>
      (await usersCollection().find({ role: ROLES.CUSTOMER, createdAt: instantWindow(start, end) }, { projection: { createdAt: 1 } })).toArray())(),
  ]);
  const paymentDays = paidPayments.map((p) => ({ day: dateStringFor(p.createdAt), cents: netCents(p) }));
  const customerDays = customers.map((c) => dateStringFor(c.createdAt));

  const revenueInRange = (s, e) => paymentDays.filter(({ day }) => day >= s && day <= e).reduce((sum, p) => sum + p.cents, 0);
  const bookingsInRange = (s, e) =>
    appointments.filter((a) => a.date >= s && a.date <= e && a.status !== APPOINTMENT_STATUS.CANCELLED).length;
  const newCustomersInRange = (s, e) => customerDays.filter((d) => d >= s && d <= e).length;

  // sameStretchValue === 0 means there's nothing from last period to meaningfully compare
  // against (not "infinite growth") — surfaced as growthPct: null, which the UI reads as
  // "no last period data" rather than a misleading percentage.
  function metricFor(valueInRange) {
    const current = periodRangeSoFar(unit, 0);
    const sameStretch = sameStretchRangeSoFar(unit, 1);
    const fullLast = periodRangeSoFar(unit, 1);
    const currentValue = valueInRange(current.start, current.end);
    const sameStretchValue = valueInRange(sameStretch.start, sameStretch.end);
    const fullLastValue = valueInRange(fullLast.start, fullLast.end);
    const growthPct =
      sameStretchValue > 0 ? Math.round(((currentValue - sameStretchValue) / sameStretchValue) * 1000) / 10 : null;
    return { current: currentValue, sameStretchLastPeriod: sameStretchValue, fullLastPeriod: fullLastValue, growthPct };
  }

  // Oldest first, so the chart reads left-to-right like every other trend here — the
  // current (still in progress) period lands last, flagged via isCurrent for the UI to
  // draw it in a visually distinct color from the 7 completed periods before it.
  function trendFor(valueInRange) {
    const points = [];
    for (let i = 7; i >= 0; i -= 1) {
      const { start: s, end: e } = periodRangeSoFar(unit, i);
      points.push({ periodStart: s, value: valueInRange(s, e), isCurrent: i === 0 });
    }
    return points;
  }

  return {
    unit,
    revenue: metricFor(revenueInRange),
    bookings: metricFor(bookingsInRange),
    newCustomers: metricFor(newCustomersInRange),
    trend: {
      revenue: trendFor(revenueInRange),
      bookings: trendFor(bookingsInRange),
      newCustomers: trendFor(newCustomersInRange),
    },
  };
}

// §SEO-analytics-followup — "which services/staff/clients actually drive the business,"
// not just aggregate totals. All three below share the same non-cancelled-bookings
// window as the trend charts (dateStringsForRange).
export async function getTopServices({ range = 30, limit = 8, employeeId } = {}) {
  const { start, end } = boundsOf(dateStringsForRange(range));
  const employeeObjectId = employeeId ? new ObjectId(employeeId) : null;
  const extra = { status: { $nin: [APPOINTMENT_STATUS.CANCELLED] }, ...(employeeObjectId ? { employeeId: employeeObjectId } : {}) };

  const [appointments, services] = await Promise.all([
    loadAppointmentsInRange({ start, end, extra }),
    (async () => (await servicesCollection().find({}, { projection: { name: 1 } })).toArray())(),
  ]);
  const serviceById = new Map(services.map((s) => [String(s._id), s.name]));

  const counts = new Map();
  for (const a of appointments) {
    if (a.status === APPOINTMENT_STATUS.CANCELLED) continue;
    for (const serviceId of a.serviceIds) {
      const key = String(serviceId);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }

  const items = [...counts.entries()]
    .map(([serviceId, count]) => ({ serviceId, name: serviceById.get(serviceId) || 'Deleted service', count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);

  return { range, items };
}

// Admin-only (never staff-scoped) — comparing headcount across staff is exactly the
// cross-staff visibility a staff account must never get (§ staff-scoped admin access).
export async function getStaffBookingsBreakdown({ range = 30 } = {}) {
  const { start, end } = boundsOf(dateStringsForRange(range));
  const [appointments, employees] = await Promise.all([
    loadAppointmentsInRange({ start, end, extra: { status: { $nin: [APPOINTMENT_STATUS.CANCELLED] } } }),
    (async () => (await employeesCollection().find({}, { projection: { name: 1 } })).toArray())(),
  ]);
  const employeeById = new Map(employees.map((e) => [String(e._id), e.name]));

  const counts = new Map();
  for (const a of appointments) {
    if (a.status === APPOINTMENT_STATUS.CANCELLED) continue;
    const key = String(a.employeeId);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const items = [...counts.entries()]
    .map(([employeeId, count]) => ({ employeeId, name: employeeById.get(employeeId) || 'Former staff member', count }))
    .sort((a, b) => b.count - a.count);

  return { range, items };
}

// Admin-only — ranks the whole client base, not one staff member's own clients. All-time
// by design, so it still reads every booking — but only each one's userId, not the
// whole document.
export async function getTopClients({ limit = 5 } = {}) {
  const appointments = await (await appointmentsCollection().find({ userId: { $nin: [null] } }, { projection: { userId: 1 } })).toArray();
  const counts = new Map();
  for (const a of appointments) {
    if (!a.userId) continue;
    const key = String(a.userId);
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  const topIds = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id);
  if (topIds.length === 0) return { items: [] };

  const users = await (
    await usersCollection().find(
      { _id: { $in: topIds.map((id) => new ObjectId(id)) } },
      { projection: { firstName: 1, lastName: 1, email: 1 } }
    )
  ).toArray();
  const userById = new Map(users.map((u) => [String(u._id), u]));

  const items = topIds
    .map((id) => {
      const user = userById.get(id);
      if (!user) return null;
      return { userId: id, firstName: user.firstName, lastName: user.lastName, email: user.email, bookingsCount: counts.get(id) };
    })
    .filter(Boolean);

  return { items };
}

const TREND_METRICS = new Set(['revenue', 'bookings']);

// §4.12 admin overview charts. `range` windows the x-axis — either a rolling day-count
// (365 → Year in the UI) or the calendar-aligned 'week'/'month' (→ Week/Month in the
// UI, dateStringsForRange above); bucketing is by the appointment's own `date` for
// bookings, and by payment `createdAt` (business-tz) for revenue.
export async function getTrend({ metric, range = 7, employeeId }) {
  if (!TREND_METRICS.has(metric)) throw badRequest(`Unknown trend metric: ${metric}`);
  const dateStrings = dateStringsForRange(range);
  const { start, end } = boundsOf(dateStrings);
  const employeeObjectId = employeeId ? new ObjectId(employeeId) : null;

  if (metric === 'revenue') {
    const appointmentIds = employeeObjectId ? await appointmentIdsForEmployee(employeeObjectId) : undefined;
    const payments = await loadPaidPayments({ start, end, appointmentIds });
    const byDate = new Map(dateStrings.map((d) => [d, 0]));
    for (const p of payments) {
      const d = dateStringFor(p.createdAt);
      if (byDate.has(d)) byDate.set(d, byDate.get(d) + netCents(p));
    }
    return { metric, range, points: dateStrings.map((date) => ({ date, revenueCents: byDate.get(date) })) };
  }

  const appointments = await loadAppointmentsInRange({ start, end, extra: employeeObjectId ? { employeeId: employeeObjectId } : {} });
  const byDate = new Map(dateStrings.map((d) => [d, { booked: 0, cancelled: 0, completed: 0 }]));
  for (const a of appointments) {
    const bucket = byDate.get(a.date);
    if (!bucket) continue;
    if (a.status === APPOINTMENT_STATUS.CANCELLED) bucket.cancelled += 1;
    else if (a.status === APPOINTMENT_STATUS.COMPLETED) bucket.completed += 1;
    else if (ACTIVE_STATUSES.includes(a.status)) bucket.booked += 1;
  }
  return { metric, range, points: dateStrings.map((date) => ({ date, ...byDate.get(date) })) };
}

export async function listClients({ page = 1, pageSize = PAGINATION.DEFAULT_LIMIT, search } = {}) {
  // Only the fields the directory shows/searches/sorts on — never password hashes or
  // other account internals, and far less data over the wire per client.
  let all = await (
    await usersCollection().find(
      { role: ROLES.CUSTOMER },
      { projection: PUBLIC_PROJECTION }
    )
  ).toArray();
  if (search) {
    const needle = search.trim().toLowerCase();
    all = all.filter((u) => `${u.firstName} ${u.lastName} ${u.email}`.toLowerCase().includes(needle));
  }
  // Alphabetical (first name, then last name as a tiebreaker) — this is a directory an
  // admin scans by name to find someone, not an activity feed, so newest-first isn't
  // the right default here.
  const sorted = [...all].sort(
    (a, b) => a.firstName.localeCompare(b.firstName) || a.lastName.localeCompare(b.lastName)
  );
  const start = (page - 1) * pageSize;
  const pageOfClients = sorted.slice(start, start + pageSize);

  // Joined stats only computed for the page actually being shown, not the whole customer
  // base — bounded by pageSize.
  const clientIds = pageOfClients.map((c) => c._id);
  const [allAppointments, allLoyaltyAccounts] = await Promise.all([
    clientIds.length
      ? (await appointmentsCollection().find({ userId: { $in: clientIds } }, { projection: { userId: 1, date: 1 } })).toArray()
      : Promise.resolve([]),
    clientIds.length
      ? (await loyaltyAccountsCollection().find({ userId: { $in: clientIds } }, { projection: { userId: 1, pointsBalance: 1 } })).toArray()
      : Promise.resolve([]),
  ]);
  const loyaltyByUser = new Map(allLoyaltyAccounts.map((a) => [String(a.userId), a.pointsBalance]));

  const clients = pageOfClients.map((c) => {
    const theirAppointments = allAppointments.filter((a) => String(a.userId) === String(c._id));
    const lastBookingDate = theirAppointments.reduce((latest, a) => (!latest || a.date > latest ? a.date : latest), null);
    return {
      ...toPublicUser(c),
      bookingsCount: theirAppointments.length,
      lastBookingDate,
      loyaltyPoints: loyaltyByUser.get(String(c._id)) ?? 0,
    };
  });

  return { clients, total: all.length, page, pageSize };
}

export async function getClientDetail(clientId) {
  const client = await usersCollection().findOne({ _id: new ObjectId(clientId), role: ROLES.CUSTOMER });
  if (!client) throw notFound('Client');

  const appointments = await (await appointmentsCollection().find({ userId: client._id })).toArray();
  const sorted = appointments.sort((a, b) => (a.date < b.date ? 1 : -1));

  return { client: toPublicUser(client), appointments: sorted };
}

// Blocking/unblocking reuses the same `isActive` flag login() already enforces — a
// blocked customer simply can't log in, same as any other deactivated account (§4.2),
// rather than a second parallel "banned" concept.
export async function setClientActive(clientId, isActive) {
  const id = new ObjectId(clientId);
  const before = await usersCollection().findOneAndUpdate(
    { _id: id, role: ROLES.CUSTOMER },
    { $set: { isActive, updatedAt: new Date() } }
  );
  if (!before) throw notFound('Client');
  return toPublicUser(await usersCollection().findOne({ _id: id }));
}
