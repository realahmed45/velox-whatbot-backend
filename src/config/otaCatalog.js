/**
 * otaCatalog — the booking sites a hotel can connect in Botlify.
 *
 * ONE rule decides what is on this list: a site must be a full two-way
 * connection in BOTH channel managers Botlify runs on — Beds24 (today) and
 * Nobeds (planned migration) — so a hotel's sites keep working when we move.
 *
 *   Site          Beds24 channel   Nobeds
 *   Booking.com   booking          certified, two-way
 *   Airbnb        airbnb           certified, two-way
 *   Expedia       expedia          certified, two-way
 *   Trip.com      trip             certified, two-way
 *   Agoda         agoda            certified, two-way
 *   Hostelworld   hostelworld      certified, two-way
 *
 * Left out on purpose: Vrbo (iCal-only in Nobeds), Google Hotels (different
 * products on each side), and anything only one of the two supports. Add a
 * site here only after confirming it in both.
 *
 * `messaging: true` = the AI can reply in that site's inbox (Booking.com and
 * Airbnb). The others sync rooms, rates, availability and bookings only.
 *
 * Plans: Starter includes 2 sites, Pro 5, Business all of them. Any site
 * beyond the plan's count is a $10/month extra channel (config/plans.js).
 *
 * Keys are stable ids stored on the property and in bookings — never rename.
 */

const CORE = [
  { key: "booking_com", name: "Booking.com", beds24: "booking", messaging: true },
  { key: "airbnb", name: "Airbnb", beds24: "airbnb", messaging: true },
  { key: "expedia", name: "Expedia", beds24: "expedia", messaging: false },
  { key: "trip_com", name: "Trip.com", beds24: "trip", messaging: false },
  { key: "agoda", name: "Agoda", beds24: "agoda", messaging: false },
  { key: "hostelworld", name: "Hostelworld", beds24: "hostelworld", messaging: false },
];

// Sites outside the shared list are not offered (kept as an empty list so the
// API shape stays the same for the app).
const OTHER = [];

const BY_KEY = new Map(CORE.map((c) => [c.key, c]));

const isCore = (key) => BY_KEY.has(key);

/** Resolve { key, name, core } for a catalog key; null for anything else. */
function resolve(key) {
  const k = String(key || "").trim();
  return BY_KEY.has(k) ? { ...BY_KEY.get(k), core: true } : null;
}

const nameOf = (key, fallback) => BY_KEY.get(key)?.name || fallback || key;

/** Sites where the AI can answer guests. */
const MESSAGING_KEYS = CORE.filter((c) => c.messaging).map((c) => c.key);

module.exports = {
  CORE,
  OTHER,
  TOTAL: CORE.length,
  MESSAGING_KEYS,
  isCore,
  resolve,
  nameOf,
};
