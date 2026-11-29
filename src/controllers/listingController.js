/**
 * listingController — "Get listed": brand-new hotels go live on Booking.com,
 * Airbnb, Expedia and Agoda through Botlify. See services/hotel/listingService.
 *
 * Property-wide content (address, photos, amenities, rules) and rooms are saved
 * through the existing /api/hotel endpoints; this controller owns the listing
 * profile, readiness, AI text, the copy-paste pack and the done-for-you request.
 */
const asyncHandler = require("express-async-handler");
const Property = require("../models/Property");
const RoomType = require("../models/RoomType");
const ListingProfile = require("../models/ListingProfile");
const listing = require("../services/hotel/listingService");
const logger = require("../utils/logger");

async function loadContext(req, { create = true } = {}) {
  const q = { workspaceId: req.workspace._id };
  const pid = req.query.propertyId || req.body?.propertyId;
  if (pid) q._id = pid;
  const property = await Property.findOne(q).sort({ createdAt: 1 });
  if (!property) {
    const e = new Error("Add your property first.");
    e.status = 404;
    throw e;
  }
  const rooms = await RoomType.find({ propertyId: property._id, active: { $ne: false } }).sort({ createdAt: 1 });
  let profile = await ListingProfile.findOne({ propertyId: property._id });
  if (!profile && create) {
    profile = await ListingProfile.create({
      workspaceId: req.workspace._id,
      propertyId: property._id,
      targets: ["booking_com", "airbnb"],
      sites: [{ ota: "booking_com" }, { ota: "airbnb" }],
      business: {
        contactEmail: property.email || req.user?.email || "",
        contactPhone: property.phone || req.user?.phone || "",
        ownerName: req.user?.name || "",
      },
    });
  }
  return { property, rooms, profile };
}

const payload = ({ property, rooms, profile }) => ({
  success: true,
  profile,
  property,
  rooms,
  readiness: listing.readiness(property, rooms, profile),
});

const fail = (res, err) => {
  res.status(err.status || 500);
  throw err;
};

// @GET /api/listing
const getListing = asyncHandler(async (req, res) => {
  try {
    res.json(payload(await loadContext(req)));
  } catch (err) {
    fail(res, err);
  }
});

const pickStr = (obj, keys, max = 4000) => {
  const out = {};
  for (const k of keys) if (typeof obj?.[k] === "string") out[k] = obj[k].slice(0, max);
  return out;
};

// @PUT /api/listing  { targets?, mode?, business?, policies?, content? }
const updateListing = asyncHandler(async (req, res) => {
  let ctx;
  try {
    ctx = await loadContext(req);
  } catch (err) {
    fail(res, err);
  }
  const { profile } = ctx;
  const body = req.body || {};

  if (Array.isArray(body.targets)) {
    const targets = [...new Set(body.targets.filter((t) => ListingProfile.OTAS.includes(t)))];
    profile.targets = targets;
    // Keep a progress row for every target (never drop history for removed ones).
    for (const ota of targets) if (!profile.sites.some((s) => s.ota === ota)) profile.sites.push({ ota });
  }
  if (["self", "assisted"].includes(body.mode)) profile.mode = body.mode;

  if (body.business && typeof body.business === "object") {
    const b = body.business;
    Object.assign(
      profile.business,
      pickStr(b, ["legalName", "ownerName", "contactEmail", "contactPhone", "licenseNumber", "taxId", "registeredAddress"], 400),
    );
    if (["individual", "company"].includes(b.entityType)) profile.business.entityType = b.entityType;
    for (const k of ["yearOpened", "totalRooms"]) {
      if (b[k] === null || b[k] === "") profile.business[k] = null;
      else if (Number.isFinite(Number(b[k]))) profile.business[k] = Math.max(0, Math.round(Number(b[k])));
    }
  }

  if (body.policies && typeof body.policies === "object") {
    const p = body.policies;
    if (["flexible", "moderate", "strict", "non_refundable"].includes(p.cancellation)) profile.policies.cancellation = p.cancellation;
    if (["none", "deposit", "full"].includes(p.prepayment)) profile.policies.prepayment = p.prepayment;
    if (Number.isFinite(Number(p.minStayNights))) profile.policies.minStayNights = Math.min(30, Math.max(1, Number(p.minStayNights)));
    if (typeof p.checkInUntil === "string") profile.policies.checkInUntil = p.checkInUntil.slice(0, 5);
    if (typeof p.taxesIncluded === "boolean") profile.policies.taxesIncluded = p.taxesIncluded;
    if (typeof p.instantBook === "boolean") profile.policies.instantBook = p.instantBook;
  }

  if (body.content && typeof body.content === "object") {
    const c = body.content;
    const lim = { headline: 120, airbnbTitle: 50, description: 4000, descriptionLocal: 4000, neighbourhood: 1500, houseRulesText: 1500 };
    for (const [k, max] of Object.entries(lim)) if (typeof c[k] === "string") profile.content[k] = c[k].slice(0, max);
  }

  await profile.save();
  res.json(payload(ctx));
});

// @POST /api/listing/generate  { tone? } — AI-draft the listing text (not saved
// until the hotel accepts it with PUT).
const generateListing = asyncHandler(async (req, res) => {
  let ctx;
  try {
    ctx = await loadContext(req);
  } catch (err) {
    fail(res, err);
  }
  const tone = typeof req.body?.tone === "string" ? req.body.tone.slice(0, 120) : "";
  const { content, ai } = await listing.generateContent(ctx.property, ctx.rooms, ctx.profile, { tone });
  for (const [k, v] of Object.entries(content)) ctx.profile.content[k] = v;
  ctx.profile.content.generatedAt = new Date();
  await ctx.profile.save();
  res.json({ ...payload(ctx), ai });
});

// @GET /api/listing/pack → text/plain download
const downloadPack = asyncHandler(async (req, res) => {
  let ctx;
  try {
    ctx = await loadContext(req);
  } catch (err) {
    fail(res, err);
  }
  const text = listing.buildPack(ctx.property, ctx.rooms, ctx.profile);
  const name = String(ctx.property.name || "listing").replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${name}-listing-pack.txt"`);
  res.send(text);
});

// @PATCH /api/listing/sites/:ota  { status?, otaHotelId?, note? }
const updateSite = asyncHandler(async (req, res) => {
  let ctx;
  try {
    ctx = await loadContext(req);
  } catch (err) {
    fail(res, err);
  }
  const { ota } = req.params;
  if (!ListingProfile.OTAS.includes(ota)) {
    res.status(400);
    throw new Error("Unknown booking site.");
  }
  const { profile } = ctx;
  let site = profile.sites.find((s) => s.ota === ota);
  if (!site) {
    profile.sites.push({ ota });
    site = profile.sites[profile.sites.length - 1];
  }
  const { status, otaHotelId, note } = req.body || {};
  if (status !== undefined) {
    if (!ListingProfile.SITE_STATES.includes(status)) {
      res.status(400);
      throw new Error("Unknown status.");
    }
    site.status = status;
  }
  if (typeof otaHotelId === "string") site.otaHotelId = otaHotelId.replace(/[^\w-]/g, "").slice(0, 40);
  if (typeof note === "string") site.note = note.slice(0, 500);
  site.updatedAt = new Date();
  await profile.save();
  res.json(payload(ctx));
});

// @POST /api/listing/assist  { preferredTime? } — ask the Botlify team to do it.
const requestAssist = asyncHandler(async (req, res) => {
  let ctx;
  try {
    ctx = await loadContext(req);
  } catch (err) {
    fail(res, err);
  }
  const { profile, property } = ctx;
  const first = profile.assisted?.status === "none" || !profile.assisted?.status;
  profile.mode = "assisted";
  profile.assisted.status = profile.assisted.status === "done" ? "requested" : profile.assisted.status === "in_progress" ? "in_progress" : "requested";
  profile.assisted.requestedAt = profile.assisted.requestedAt || new Date();
  if (typeof req.body?.preferredTime === "string") profile.assisted.preferredTime = req.body.preferredTime.slice(0, 200);
  profile.assisted.updatedAt = new Date();
  await profile.save();

  if (first) {
    require("../services/adminEvents")
      .record("listing_assist", {
        userId: req.user?._id,
        userEmail: req.user?.email,
        userName: req.user?.name,
        workspaceId: req.workspace._id,
        message: `${property.name} asked us to list them on ${profile.targets.map((t) => listing.OTA_LABEL[t]).join(", ")}`,
        meta: { propertyId: property._id, targets: profile.targets },
      })
      .catch(() => {});
    try {
      const { sendEmail } = require("../services/emailService");
      const to = process.env.ADMIN_NOTIFY_EMAIL || process.env.SUPPORT_EMAIL;
      if (to) {
        const r = listing.readiness(property, ctx.rooms, profile);
        await sendEmail({
          to,
          subject: `New listing setup request: ${property.name}`,
          text:
            `${property.name} (${[property.city, property.country].filter(Boolean).join(", ")}) wants Botlify to list them on ` +
            `${profile.targets.map((t) => listing.OTA_LABEL[t]).join(", ")}.\n\n` +
            `Contact: ${profile.business.ownerName || "-"} · ${profile.business.contactEmail || "-"} · ${profile.business.contactPhone || "-"}\n` +
            `Preferred time: ${profile.assisted.preferredTime || "-"}\n` +
            `Readiness: ${r.overall}%\n\nOpen the admin panel → Listings to see the full listing pack.`,
        });
      }
    } catch (err) {
      logger.warn(`[listing] assist email failed: ${err.message}`);
    }
  }
  res.json(payload(ctx));
});

// ─── Admin ──────────────────────────────────────────────────────────────────

// @GET /api/admin/listings?assisted=1
const adminListListings = asyncHandler(async (req, res) => {
  const q = req.query.assisted ? { "assisted.status": { $in: ["requested", "in_progress"] } } : {};
  const profiles = await ListingProfile.find(q).sort({ "assisted.requestedAt": -1, updatedAt: -1 }).limit(200).lean();
  const props = await Property.find({ _id: { $in: profiles.map((p) => p.propertyId) } }).lean();
  const rooms = await RoomType.find({ propertyId: { $in: profiles.map((p) => p.propertyId) }, active: { $ne: false } }).lean();
  const byId = new Map(props.map((p) => [String(p._id), p]));
  res.json({
    success: true,
    listings: profiles.map((pr) => {
      const property = byId.get(String(pr.propertyId)) || {};
      const rs = rooms.filter((r) => String(r.propertyId) === String(pr.propertyId));
      return {
        _id: pr._id,
        workspaceId: pr.workspaceId,
        propertyName: property.name || "—",
        city: property.city || "",
        country: property.country || "",
        targets: pr.targets,
        mode: pr.mode,
        business: pr.business,
        sites: pr.sites,
        assisted: pr.assisted,
        readiness: listing.readiness(property, rs, pr),
        updatedAt: pr.updatedAt,
      };
    }),
  });
});

// @GET /api/admin/listings/:id/pack
const adminListingPack = asyncHandler(async (req, res) => {
  const profile = await ListingProfile.findById(req.params.id);
  if (!profile) {
    res.status(404);
    throw new Error("Not found");
  }
  const property = await Property.findById(profile.propertyId);
  const rooms = await RoomType.find({ propertyId: profile.propertyId, active: { $ne: false } });
  res.json({ success: true, pack: listing.buildPack(property, rooms, profile) });
});

// @PATCH /api/admin/listings/:id  { assistedStatus?, adminNotes?, site?: { ota, status, otaHotelId } }
const adminUpdateListing = asyncHandler(async (req, res) => {
  const profile = await ListingProfile.findById(req.params.id);
  if (!profile) {
    res.status(404);
    throw new Error("Not found");
  }
  const { assistedStatus, adminNotes, site } = req.body || {};
  if (["none", "requested", "in_progress", "done"].includes(assistedStatus)) profile.assisted.status = assistedStatus;
  if (typeof adminNotes === "string") profile.assisted.adminNotes = adminNotes.slice(0, 2000);
  profile.assisted.updatedAt = new Date();
  if (site && ListingProfile.OTAS.includes(site.ota)) {
    let row = profile.sites.find((s) => s.ota === site.ota);
    if (!row) {
      profile.sites.push({ ota: site.ota });
      row = profile.sites[profile.sites.length - 1];
    }
    if (ListingProfile.SITE_STATES.includes(site.status)) row.status = site.status;
    if (typeof site.otaHotelId === "string") row.otaHotelId = site.otaHotelId.replace(/[^\w-]/g, "").slice(0, 40);
    row.updatedAt = new Date();
    if (site.status && ["live", "submitted"].includes(site.status)) {
      require("../services/notificationService")
        .notify(profile.workspaceId, {
          type: "listing.update",
          title: `${listing.OTA_LABEL[site.ota]}: ${site.status === "live" ? "your listing is live" : "listing submitted"}`,
          body:
            site.status === "live"
              ? "Your new listing is approved. Connect it in Get listed so rooms and guest messages sync."
              : "We've submitted your listing. The site usually reviews it within 1–3 days.",
          link: "/dashboard/get-listed",
          channel: site.ota,
        })
        .catch(() => {});
    }
  }
  await profile.save();
  res.json({ success: true, profile });
});

module.exports = {
  getListing,
  updateListing,
  generateListing,
  downloadPack,
  updateSite,
  requestAssist,
  adminListListings,
  adminListingPack,
  adminUpdateListing,
};
