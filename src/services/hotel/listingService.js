/**
 * listingService — the "get listed" engine for hotels that have never been on
 * a booking site.
 *
 *  - readiness(): per-site checklist of what Booking.com / Airbnb / Expedia /
 *    Agoda will ask for, computed from Property + RoomTypes + ListingProfile.
 *    Each item points at the wizard step that fixes it.
 *  - generateContent(): AI-drafted listing text (English + Bahasa Indonesia)
 *    from the hotel's own data. Never invents facts — falls back to a plain
 *    template when no AI key is configured.
 *  - buildPack(): the copy-paste "listing pack" — every field in the order the
 *    OTA signup screens ask for it. Used by the hotel (self mode) and by our
 *    team / consultants (assisted mode).
 *
 * Nothing here talks to an OTA. Once a site is approved the hotel enters its
 * new hotel ID and the existing WuBook auto-connect takes over.
 */
const ai = require("../ai");
const logger = require("../../utils/logger");

const OTA_LABEL = {
  booking_com: "Booking.com",
  airbnb: "Airbnb",
  trip_com: "Trip.com",
  expedia: "Expedia",
  agoda: "Agoda",
};

// Sensible photo targets: Airbnb hard-requires 5; Booking.com ranks listings
// with 24+ photos noticeably higher; we ask for at least 10 to go live.
const PHOTO_MIN = { booking_com: 10, airbnb: 5, trip_com: 10, expedia: 10, agoda: 10 };

const filled = (v) => (typeof v === "string" ? v.trim().length > 0 : v !== null && v !== undefined && v !== "");

/** Every check, tagged with the sites that need it and the step that fixes it. */
function checks(property, rooms, profile) {
  const p = property || {};
  const b = profile?.business || {};
  const c = profile?.content || {};
  const pol = profile?.policies || {};
  const live = (rooms || []).filter((r) => r.active !== false);
  const photos = (p.photos || []).filter((x) => x.url).length;
  const ALL = ["booking_com", "airbnb", "trip_com", "expedia", "agoda"];
  const HOTELS = ["booking_com", "trip_com", "expedia", "agoda"];

  return [
    { key: "name", label: "Property name", step: "property", sites: ALL, ok: filled(p.name) },
    { key: "type", label: "Property type", step: "property", sites: ALL, ok: filled(p.propertyType) },
    {
      key: "address",
      label: "Full street address, city and country",
      step: "property",
      sites: ALL,
      ok: filled(p.address) && filled(p.city) && filled(p.country),
    },
    {
      key: "map",
      label: "Map pin (latitude / longitude)",
      step: "property",
      sites: ALL,
      ok: Number.isFinite(p.latitude) && Number.isFinite(p.longitude),
      optional: true,
    },
    { key: "times", label: "Check-in and check-out times", step: "policies", sites: ALL, ok: filled(p.checkInTime) && filled(p.checkOutTime) },
    { key: "legal", label: "Legal / business name", step: "business", sites: HOTELS, ok: filled(b.legalName) },
    { key: "owner", label: "Owner or manager name", step: "business", sites: ALL, ok: filled(b.ownerName) },
    {
      key: "contact",
      label: "Hotel email and phone (these become the site logins)",
      step: "business",
      sites: ALL,
      ok: /\S+@\S+\.\S+/.test(b.contactEmail || "") && filled(b.contactPhone),
    },
    { key: "license", label: "Business licence number (NIB)", step: "business", sites: HOTELS, ok: filled(b.licenseNumber), optional: true },
    { key: "tax", label: "Tax ID (NPWP)", step: "business", sites: ["expedia"], ok: filled(b.taxId), optional: true },
    { key: "rooms", label: "At least one room type", step: "rooms", sites: ALL, ok: live.length > 0 },
    {
      key: "roomPrice",
      label: "A nightly price on every room type",
      step: "rooms",
      sites: ALL,
      ok: live.length > 0 && live.every((r) => Number(r.baseRate) > 0),
    },
    {
      key: "roomBeds",
      label: "Bed setup on every room type (e.g. 1 king bed)",
      step: "rooms",
      sites: ALL,
      ok: live.length > 0 && live.every((r) => filled(r.bedConfig)),
    },
    {
      key: "roomGuests",
      label: "Max guests on every room type",
      step: "rooms",
      sites: ALL,
      ok: live.length > 0 && live.every((r) => Number(r.maxOccupancy) > 0),
    },
    {
      key: "roomSize",
      label: "Room size (m²) on every room type",
      step: "rooms",
      sites: HOTELS,
      ok: live.length > 0 && live.every((r) => Number(r.sizeSqm) > 0),
      optional: true,
    },
    {
      key: "roomPhotos",
      label: "At least one photo of every room type",
      step: "photos",
      sites: ALL,
      ok: live.length > 0 && live.every((r) => (r.photos || []).some((x) => x.url)),
    },
    ...Object.entries(PHOTO_MIN).map(([ota, min]) => ({
      key: `photos_${ota}`,
      label: `${min}+ property photos (you have ${photos})`,
      step: "photos",
      sites: [ota],
      ok: photos >= min,
    })),
    { key: "amenities", label: "At least 5 facilities ticked", step: "amenities", sites: ALL, ok: (p.amenities || []).length >= 5 },
    { key: "cancel", label: "Cancellation policy", step: "policies", sites: ALL, ok: filled(pol.cancellation) },
    { key: "headline", label: "Listing headline", step: "content", sites: HOTELS, ok: filled(c.headline) },
    { key: "airbnbTitle", label: "Airbnb title (50 characters max)", step: "content", sites: ["airbnb"], ok: filled(c.airbnbTitle) },
    {
      key: "description",
      label: "Property description (150+ characters)",
      step: "content",
      sites: ALL,
      ok: (c.description || "").trim().length >= 150,
    },
    { key: "houseRules", label: "House rules text", step: "content", sites: ["airbnb"], ok: filled(c.houseRulesText) },
  ];
}

/**
 * Readiness per target site.
 * @returns {{ sites: Array<{ota,label,score,ready,missing:[],warnings:[]}>, overall:number }}
 */
function readiness(property, rooms, profile) {
  const all = checks(property, rooms, profile);
  const targets = profile?.targets?.length ? profile.targets : ["booking_com", "airbnb"];
  const sites = targets.map((ota) => {
    const mine = all.filter((x) => x.sites.includes(ota));
    const required = mine.filter((x) => !x.optional);
    const done = required.filter((x) => x.ok).length;
    const pick = (x) => ({ key: x.key, label: x.label, step: x.step });
    return {
      ota,
      label: OTA_LABEL[ota] || ota,
      score: required.length ? Math.round((done / required.length) * 100) : 100,
      ready: done === required.length,
      missing: required.filter((x) => !x.ok).map(pick),
      warnings: mine.filter((x) => x.optional && !x.ok).map(pick),
    };
  });
  const overall = sites.length ? Math.round(sites.reduce((a, s) => a + s.score, 0) / sites.length) : 0;
  return { sites, overall };
}

// ── AI listing text ─────────────────────────────────────────────────────────

const CANCEL_TEXT = {
  flexible: "Free cancellation up to 1 day before arrival",
  moderate: "Free cancellation up to 5 days before arrival",
  strict: "Free cancellation up to 14 days before arrival, then 50% charged",
  non_refundable: "Non-refundable",
};

function factSheet(property, rooms, profile) {
  const p = property || {};
  const r = p.rules || {};
  const roomLines = (rooms || [])
    .filter((x) => x.active !== false)
    .map(
      (x) =>
        `- ${x.name}: ${x.unitsCount || 1} unit(s), up to ${x.maxOccupancy || 2} guests` +
        (x.bedConfig ? `, ${x.bedConfig}` : "") +
        (x.sizeSqm ? `, ${x.sizeSqm} m²` : "") +
        (x.amenities?.length ? `, has ${x.amenities.slice(0, 12).join(", ")}` : "") +
        (x.breakfast?.included ? ", breakfast included" : ""),
    )
    .join("\n");
  return [
    `Name: ${p.name || ""}`,
    `Type: ${p.propertyType || "hotel"}`,
    `Location: ${[p.address, p.city, p.country].filter(Boolean).join(", ")}`,
    p.starRating ? `Stars: ${p.starRating}` : "",
    `Facilities: ${(p.amenities || []).join(", ") || "not specified"}`,
    p.services?.length ? `Services: ${p.services.filter((s) => s.enabled !== false).map((s) => s.name).join(", ")}` : "",
    `Check-in from ${p.checkInTime || "14:00"}, check-out until ${p.checkOutTime || "11:00"}`,
    `Children ${r.childrenWelcome === false ? "not allowed" : "welcome"}; pets ${r.petsAllowed ? "allowed" : "not allowed"}; smoking ${r.smokingAllowed ? "allowed" : "not allowed"}; parties ${r.partiesAllowed ? "allowed" : "not allowed"}` +
      (r.quietHours ? `; quiet hours ${r.quietHours}` : ""),
    p.description ? `Owner's own description: ${p.description.slice(0, 1500)}` : "",
    `Rooms:\n${roomLines || "- (none yet)"}`,
    profile?.business?.yearOpened ? `Opened: ${profile.business.yearOpened}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function templateContent(property, rooms) {
  const p = property || {};
  const where = [p.city, p.country].filter(Boolean).join(", ");
  const kind = p.propertyType || "hotel";
  const am = (p.amenities || []).slice(0, 6).join(", ");
  const roomNames = (rooms || []).filter((r) => r.active !== false).map((r) => r.name).join(", ");
  const r = p.rules || {};
  return {
    headline: `${p.name || "Our " + kind} — a welcoming ${kind} in ${where || "a great location"}`.slice(0, 120),
    airbnbTitle: `${p.name || "Lovely " + kind}${p.city ? " · " + p.city : ""}`.slice(0, 50),
    description:
      `${p.name || "Our " + kind} is a ${kind} in ${where || "a convenient location"}. ` +
      (roomNames ? `Guests can choose from ${roomNames}. ` : "") +
      (am ? `Facilities include ${am}. ` : "") +
      `Check-in is from ${p.checkInTime || "14:00"} and check-out is until ${p.checkOutTime || "11:00"}. ` +
      `Our team is happy to help with airport transfers, tours and local tips — message us any time.`,
    descriptionLocal: "",
    neighbourhood: p.city ? `Located in ${p.city}, close to local restaurants, shops and attractions.` : "",
    houseRulesText: [
      `Check-in from ${p.checkInTime || "14:00"}, check-out by ${p.checkOutTime || "11:00"}.`,
      r.smokingAllowed ? "" : "No smoking inside.",
      r.petsAllowed ? "Pets are welcome." : "No pets.",
      r.partiesAllowed ? "" : "No parties or events.",
      r.quietHours ? `Quiet hours ${r.quietHours}.` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

/** Pull the first {...} block out of a model reply and parse it. */
function parseJson(text) {
  if (!text) return null;
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]);
  } catch {
    return null;
  }
}

/**
 * Draft the listing text. Returns { content, ai: boolean }.
 * `tone` is a free hint from the hotel ("romantic", "family", "surf"...).
 */
async function generateContent(property, rooms, profile, { tone = "" } = {}) {
  const facts = factSheet(property, rooms, profile);
  const system =
    "You write hotel listings for Booking.com and Airbnb. Use ONLY the facts given — never invent facilities, " +
    "distances, awards or views that are not listed. Warm, specific, scannable. No emojis, no ALL CAPS, " +
    "no phone numbers, emails or website links (the booking sites forbid them). Return valid JSON only.";
  const user =
    `Facts about the property:\n${facts}\n\n` +
    (tone ? `Desired tone / audience: ${tone}\n\n` : "") +
    `Return JSON with these keys:\n` +
    `"headline": one sentence, max 110 characters, for Booking.com.\n` +
    `"airbnbTitle": max 50 characters (hard limit), for Airbnb.\n` +
    `"description": 3 short paragraphs in English, 600-1200 characters total: the stay, the rooms, the facilities/services.\n` +
    `"descriptionLocal": the same description in natural Bahasa Indonesia.\n` +
    `"neighbourhood": 2-3 sentences about the area, using only the location given (no invented distances).\n` +
    `"houseRulesText": the house rules as short lines separated by \\n.`;

  let out = null;
  try {
    out = parseJson(await ai.complete({ system, user, maxTokens: 1800, temperature: 0.6 }));
  } catch (err) {
    logger.warn(`[listing] AI generation failed: ${err.message}`);
  }
  const base = templateContent(property, rooms);
  if (!out) return { content: base, ai: false };
  const s = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  return {
    ai: true,
    content: {
      headline: s(out.headline, 120) || base.headline,
      airbnbTitle: s(out.airbnbTitle, 50) || base.airbnbTitle,
      description: s(out.description, 4000) || base.description,
      descriptionLocal: s(out.descriptionLocal, 4000),
      neighbourhood: s(out.neighbourhood, 1500) || base.neighbourhood,
      houseRulesText: s(out.houseRulesText, 1500) || base.houseRulesText,
    },
  };
}

// ── Listing pack (copy-paste text) ──────────────────────────────────────────

function buildPack(property, rooms, profile) {
  const p = property || {};
  const b = profile?.business || {};
  const c = profile?.content || {};
  const pol = profile?.policies || {};
  const r = p.rules || {};
  const yes = (v) => (v ? "Yes" : "No");
  const live = (rooms || []).filter((x) => x.active !== false);
  const lines = [
    `LISTING PACK — ${p.name || "Property"}`,
    `Prepared by Botlify · ${new Date().toISOString().slice(0, 10)}`,
    "",
    "== BUSINESS ==",
    `Account type: ${b.entityType === "individual" ? "Individual" : "Company"}`,
    `Legal name: ${b.legalName || "-"}`,
    `Owner / manager: ${b.ownerName || "-"}`,
    `Login email: ${b.contactEmail || "-"}`,
    `Phone: ${b.contactPhone || "-"}`,
    `Business licence (NIB): ${b.licenseNumber || "-"}`,
    `Tax ID (NPWP): ${b.taxId || "-"}`,
    `Registered address: ${b.registeredAddress || "-"}`,
    `Year opened: ${b.yearOpened || "-"} · Total rooms: ${b.totalRooms || live.reduce((a, x) => a + (x.unitsCount || 1), 0)}`,
    "",
    "== PROPERTY ==",
    `Name: ${p.name || "-"}`,
    `Type: ${p.propertyType || "hotel"}${p.starRating ? ` · ${p.starRating} stars` : ""}`,
    `Address: ${[p.address, p.city, p.state, p.zipCode, p.country].filter(Boolean).join(", ") || "-"}`,
    `Map pin: ${Number.isFinite(p.latitude) ? `${p.latitude}, ${p.longitude}` : "-"}`,
    `Currency: ${p.currency || "-"}`,
    "",
    "== LISTING TEXT ==",
    `Headline (Booking.com): ${c.headline || "-"}`,
    `Title (Airbnb): ${c.airbnbTitle || "-"}`,
    "",
    "Description (English):",
    c.description || "-",
    "",
    ...(c.descriptionLocal ? ["Deskripsi (Bahasa Indonesia):", c.descriptionLocal, ""] : []),
    "The neighbourhood:",
    c.neighbourhood || "-",
    "",
    "== ROOMS ==",
    ...live.flatMap((x, i) => [
      `${i + 1}. ${x.name}`,
      `   Units: ${x.unitsCount || 1} · Max guests: ${x.maxOccupancy || 2} (adults ${x.maxAdults || 2}, children ${x.maxChildren ?? 0})`,
      `   Beds: ${x.bedConfig || "-"} · Size: ${x.sizeSqm ? x.sizeSqm + " m²" : "-"} · Bathroom: ${x.bathroom || "private"}`,
      `   Price per night: ${x.baseRate || "-"} ${x.currency || p.currency || ""} (for ${x.baseOccupancy || 2} guests${x.extraGuestFee ? `, +${x.extraGuestFee} per extra guest` : ""})`,
      `   Breakfast: ${x.breakfast?.included ? "Included" : x.breakfast?.price ? `Optional, ${x.breakfast.price}` : "Not offered"}`,
      `   Room amenities: ${(x.amenities || []).join(", ") || "-"}`,
      `   Photos: ${(x.photos || []).filter((ph) => ph.url).length}`,
    ]),
    "",
    "== FACILITIES ==",
    (p.amenities || []).join(", ") || "-",
    "",
    "== POLICIES ==",
    `Check-in: from ${p.checkInTime || "14:00"} until ${pol.checkInUntil || "22:00"} · Check-out: until ${p.checkOutTime || "11:00"}`,
    `Cancellation: ${CANCEL_TEXT[pol.cancellation] || "-"}`,
    `Prepayment: ${pol.prepayment === "full" ? "Full prepayment" : pol.prepayment === "deposit" ? "Deposit" : "None — pay at the property"}`,
    `Minimum stay: ${pol.minStayNights || 1} night(s) · Taxes included in price: ${yes(pol.taxesIncluded !== false)}`,
    `Children: ${r.childrenWelcome === false ? "Not allowed" : `Welcome (adult rate from age ${r.childAgeLimit || 12})`}`,
    `Pets: ${yes(r.petsAllowed)} · Smoking: ${yes(r.smokingAllowed)} · Parties: ${yes(r.partiesAllowed)}`,
    `Quiet hours: ${r.quietHours || "-"} · Minimum check-in age: ${r.minAge || "-"}`,
    `Airbnb Instant Book: ${yes(pol.instantBook !== false)}`,
    "",
    "House rules:",
    c.houseRulesText || "-",
    "",
    "== PHOTOS ==",
    ...(p.photos || []).filter((x) => x.url).map((x, i) => `${i + 1}. ${x.url}${x.caption ? ` — ${x.caption}` : ""}`),
    ...live.flatMap((x) => (x.photos || []).filter((ph) => ph.url).map((ph) => `[${x.name}] ${ph.url}`)),
    "",
    "== CHANNEL MANAGER ==",
    "Booking.com: Account → Connectivity provider → search “WuBook” → Connect.",
    "Expedia: Rooms and rates → Connectivity settings → choose “WuBook”.",
    "Trip.com: our team switches the connection on within a working day.",
    "Airbnb: log in once from the secure link Botlify sends.",
  ];
  return lines.join("\n");
}

module.exports = { readiness, generateContent, buildPack, OTA_LABEL, PHOTO_MIN };
