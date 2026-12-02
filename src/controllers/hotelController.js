const asyncHandler = require("express-async-handler");
const Property = require("../models/Property");
const RoomType = require("../models/RoomType");
const HotelBooking = require("../models/HotelBooking");
const channexService = require("../services/channels/channexService");
const beds24Service = require("../services/channels/beds24Service");
const zodomusService = require("../services/channels/zodomusService");
const wubookService = require("../services/channels/wubookService");
const {
  createBooking,
  cancelBooking,
} = require("../services/hotel/bookingService");
const {
  nightlyAvailability,
  getAvailableUnits,
  toDay,
} = require("../services/hotel/availability");
const {
  evaluateReadiness,
  refreshConnectionState,
} = require("../services/hotel/connectionService");
const logger = require("../utils/logger");

// ─── Properties ─────────────────────────────────────────────────────────────

// @GET /api/hotel/properties
const listProperties = asyncHandler(async (req, res) => {
  const properties = await Property.find({
    workspaceId: req.workspace._id,
  }).sort({ createdAt: 1 });
  res.json({ success: true, properties });
});

// @POST /api/hotel/properties — manual create (no OTA import)
const createProperty = asyncHandler(async (req, res) => {
  const b = req.body || {};
  if (!b.name) {
    res.status(400);
    throw new Error("Property name is required");
  }

  // Properties are billed individually, so the plan caps how many a workspace
  // can run. Checked here rather than in the UI so it holds for API callers too.
  const { getPlan } = require("../config/plans");
  const limit = getPlan(req.workspace.subscription?.plan)?.limits?.properties;
  if (limit && limit > 0) {
    const existing = await Property.countDocuments({
      workspaceId: req.workspace._id,
      active: true,
    });
    if (existing >= limit) {
      res.status(403);
      throw new Error(
        `Your plan covers ${limit} propert${limit === 1 ? "y" : "ies"}. ` +
          "Upgrade to add another.",
      );
    }
  }
  const property = await Property.create({
    workspaceId: req.workspace._id,
    name: b.name,
    description: b.description || "",
    propertyType: b.propertyType || "hotel",
    address: b.address || "",
    city: b.city || "",
    country: b.country || "",
    timezone: b.timezone || req.workspace.timezone || "UTC",
    currency: b.currency || "USD",
    checkInTime: b.checkInTime || "14:00",
    checkOutTime: b.checkOutTime || "11:00",
    phone: b.phone || "",
    email: b.email || "",
    photos: Array.isArray(b.photos)
      ? b.photos.map((p, i) =>
          typeof p === "string" ? { url: p, position: i } : p,
        )
      : [],
    transfers: b.transfers || {},
  });
  res.status(201).json({ success: true, property });
});

// @PUT /api/hotel/properties/:id
const updateProperty = asyncHandler(async (req, res) => {
  const allowed = [
    "name",
    "description",
    "propertyType",
    "address",
    "city",
    "state",
    "country",
    "zipCode",
    "latitude",
    "longitude",
    "timezone",
    "currency",
    "checkInTime",
    "checkOutTime",
    "policies",
    "phone",
    "email",
    "photos",
    "amenities",
    "starRating",
    "transfers",
    "rules",
    "paymentMethods",
    "services",
    "active",
  ];
  // Nested field: the OTAs the hotel says they're listed on (intent, not state).
  if (Array.isArray(req.body.requestedOtas)) {
    req.body["channel.requestedOtas"] = req.body.requestedOtas
      .filter((v) => typeof v === "string")
      .slice(0, 60);
    allowed.push("channel.requestedOtas");
  }
  const update = {};
  for (const k of allowed) {
    if (req.body[k] !== undefined) update[k] = req.body[k];
  }
  const property = await Property.findOneAndUpdate(
    { _id: req.params.id, workspaceId: req.workspace._id },
    { $set: update },
    { new: true },
  );
  if (!property) {
    res.status(404);
    throw new Error("Property not found");
  }
  res.json({ success: true, property });
});

// ─── Channex connect / import ───────────────────────────────────────────────

// @GET /api/hotel/channex/properties — properties visible on our Channex key
// that aren't imported into a workspace yet (onboarding picker).
const listChannexProperties = asyncHandler(async (req, res) => {
  if (!channexService.isConfigured()) {
    res.status(503);
    throw new Error(
      "OTA sync isn't configured yet. Add your rooms manually for now.",
    );
  }
  const [remote, local] = await Promise.all([
    channexService.listProperties(),
    Property.find({ "channel.channexPropertyId": { $ne: null } })
      .select("channel.channexPropertyId")
      .lean(),
  ]);
  const taken = new Set(local.map((p) => p.channel.channexPropertyId));
  res.json({
    success: true,
    properties: remote.map((p) => ({
      channexId: p.id,
      name: p.title || p.name,
      city: p.city,
      country: p.country,
      currency: p.currency,
      alreadyImported: taken.has(p.id),
    })),
  });
});

// @POST /api/hotel/channex/import — { channexPropertyId } → import content
// (property, rooms, photos) and register the reservation webhook.
const importChannexProperty = asyncHandler(async (req, res) => {
  const { channexPropertyId } = req.body;
  if (!channexPropertyId) {
    res.status(400);
    throw new Error("channexPropertyId is required");
  }
  const existing = await Property.findOne({
    "channel.channexPropertyId": channexPropertyId,
    workspaceId: { $ne: req.workspace._id },
  });
  if (existing) {
    res.status(409);
    throw new Error("This property is already connected to another account.");
  }
  const { property, roomTypes } = await channexService.importProperty(
    req.workspace._id,
    channexPropertyId,
  );
  try {
    await channexService.registerWebhook(channexPropertyId);
  } catch (err) {
    logger.warn("[hotel] channex webhook registration failed", {
      err: err.message,
    });
  }
  res.json({ success: true, property, roomTypes });
});

// ─── Beds24 connect / import ────────────────────────────────────────────────

// @GET /api/hotel/beds24/properties — properties visible on our Beds24 token
// that aren't imported into a workspace yet (onboarding picker).
const listBeds24Properties = asyncHandler(async (req, res) => {
  if (!beds24Service.isConfigured()) {
    res.status(503);
    throw new Error(
      "Beds24 sync isn't configured yet. Add your rooms manually for now.",
    );
  }
  const [remote, local] = await Promise.all([
    beds24Service.listProperties(),
    Property.find({ "channel.beds24PropertyId": { $ne: null } })
      .select("channel.beds24PropertyId")
      .lean(),
  ]);
  const taken = new Set(local.map((p) => p.channel.beds24PropertyId));
  res.json({
    success: true,
    properties: remote.map((p) => ({
      beds24Id: String(p.id),
      name: p.name || p.propertyName,
      city: p.city,
      country: p.country,
      currency: p.currency,
      rooms: (p.roomTypes || []).length,
      alreadyImported: taken.has(String(p.id)),
    })),
  });
});

// @POST /api/hotel/beds24/import — { beds24PropertyId } → import content
// (property, rooms). Beds24 booking webhooks can't be registered over API V2,
// so we hand back the callback URL for the owner to paste into their panel;
// the poll job covers them until they do.
const importBeds24Property = asyncHandler(async (req, res) => {
  const { beds24PropertyId } = req.body;
  if (!beds24PropertyId) {
    res.status(400);
    throw new Error("beds24PropertyId is required");
  }
  const existing = await Property.findOne({
    "channel.beds24PropertyId": String(beds24PropertyId),
    workspaceId: { $ne: req.workspace._id },
  });
  if (existing) {
    res.status(409);
    throw new Error("This property is already connected to another account.");
  }
  const { property, roomTypes } = await beds24Service.importProperty(
    req.workspace._id,
    String(beds24PropertyId),
  );
  let webhook = null;
  try {
    webhook = await beds24Service.registerWebhook(String(beds24PropertyId));
  } catch (err) {
    logger.warn("[hotel] beds24 webhook setup failed", { err: err.message });
  }
  const bookings = await backfillBookings(beds24Service, String(beds24PropertyId));
  res.json({ success: true, property, roomTypes, webhook, bookings });
});

// ─── WuBook connect ─────────────────────────────────────────────────────────

// @GET /api/hotel/wubook/status
const wubookStatus = asyncHandler(async (req, res) => {
  res.json({ success: true, configured: wubookService.isConfigured(), messaging: wubookService.messagingConfigured() });
});

// @POST /api/hotel/wubook/import  { lcode } — mirror the WuBook property's rooms
// and linked booking sites into this workspace's property.
const importWubookProperty = asyncHandler(async (req, res) => {
  if (!wubookService.isConfigured()) {
    res.status(503);
    throw new Error("Channel sync is being switched on for your account — we'll email you.");
  }
  const lcode = String(req.body?.lcode || "").replace(/\D/g, "");
  if (!lcode) {
    res.status(400);
    throw new Error("Enter your WuBook property code (numbers only).");
  }
  const taken = await Property.findOne({ "channel.wubookLcode": lcode, workspaceId: { $ne: req.workspace._id } });
  if (taken) {
    res.status(409);
    throw new Error("This WuBook property is already connected to another Botlify account.");
  }
  // Attach to the workspace's existing property (onboarding usually created
  // it) so rooms and bookings land in one place.
  const current = await resolveProperty(req);
  if (current && !current.channel?.wubookLcode) {
    await Property.updateOne({ _id: current._id }, { $set: { "channel.wubookLcode": lcode } });
  }
  let result;
  try {
    result = await wubookService.importProperty(req.workspace._id, lcode, { name: current?.name });
  } catch (err) {
    logger.warn("[hotel] wubook import failed", { err: err.message });
    res.status(400);
    throw new Error(
      /fault|failed \(/i.test(err.message)
        ? "WuBook didn't recognise that property code for our account. Check the code in WooDoo."
        : "Couldn't reach WuBook: " + err.message,
    );
  }
  const sync = await refreshConnectionState(result.property).catch(() => null);
  res.json({
    success: true,
    property: result.property,
    roomTypes: result.roomTypes.map((r) => ({ _id: r._id, name: r.name, unitsCount: r.unitsCount })),
    channels: result.channels,
    connection: sync,
  });
});

/**
 * Give the workspace's property a WuBook property code automatically, from the
 * pool of empty WooDoo properties pre-created in our corporate account
 * (WUBOOK_SPARE_LCODES="1001,1002,…"). WuBook's public API has no "create
 * property" call; the pool keeps the hotelier's flow zero-touch.
 */
async function ensureWubookProperty(req) {
  let property = await resolveProperty(req);
  if (!property) {
    property = await Property.create({ workspaceId: req.workspace._id, name: req.workspace.name || "My hotel" });
  }
  if (property.channel?.wubookLcode) return property;
  const pool = String(process.env.WUBOOK_SPARE_LCODES || "")
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  for (const lcode of pool) {
    // Atomic claim: only succeeds if no property holds this code yet.
    const inUse = await Property.exists({ "channel.wubookLcode": lcode });
    if (inUse) continue;
    const claimed = await Property.findOneAndUpdate(
      { _id: property._id, "channel.wubookLcode": null },
      { $set: { "channel.wubookLcode": lcode, "channel.provider": "wubook", "channel.status": "pending" } },
      { new: true },
    );
    if (claimed && (await Property.countDocuments({ "channel.wubookLcode": lcode })) === 1) {
      logger.info(`[WuBook] lcode ${lcode} assigned to ws=${req.workspace._id}`);
      const left = pool.length - (await Property.countDocuments({ "channel.wubookLcode": { $in: pool } }));
      if (left <= 2) logger.warn(`[WuBook] only ${left} spare WuBook properties left — add more to WUBOOK_SPARE_LCODES`);
      return claimed;
    }
    // Lost a race — release and try the next code.
    await Property.updateOne({ _id: property._id }, { $set: { "channel.wubookLcode": null } });
  }
  return property; // no spare property: startSiteConnection explains it's being prepared
}

// ── Managed mode (Beds24) ───────────────────────────────────────────────────
// All hotels live in the Botlify Beds24 account, so the hotel never configures
// a channel manager. It picks its booking sites; the Botlify team connects
// them in Beds24 (Admin → Channels) and the hotel sees the honest status.

const { managedMode, queueSite: queueManagedSite, syncSites: syncManagedSites } = require("../services/channels/managedSites");

/** The hotel asks for a booking site in managed mode → queue it for the team. */
async function startManagedSite(req, res) {
  const otaCatalog = require("../config/otaCatalog");
  const site = otaCatalog.resolve(req.body?.ota);
  if (!site) {
    res.status(400);
    throw new Error("Pick a booking site from the list.");
  }
  let property = await resolveProperty(req);
  if (!property) {
    property = await Property.create({ workspaceId: req.workspace._id, name: req.workspace.name || "My hotel" });
  }
  try {
    require("../services/planLimits").assertChannelSlot(req.workspace, property, site.key);
  } catch (err) {
    return res.status(err.status || 402).json({
      success: false,
      message: err.message,
      code: err.code || "plan_limit",
      ota: site.key,
      price: err.price,
    });
  }
  const entry = await queueManagedSite(property, { ota: site.key, otaHotelId: req.body?.otaHotelId });
  notifyTeamConnect(req, entry).catch(() => {});
  return res.json({ success: true, site: entry, managed: true });
}

// @GET /api/hotel/wubook/sites → each site's connection progress
const listWubookSites = asyncHandler(async (req, res) => {
  const property = await resolveProperty(req);
  if (managedMode()) {
    return res.json({
      success: true,
      configured: true,
      managed: true,
      linked: !!property?.channel?.beds24PropertyId,
      lastSyncAt: property?.channel?.lastSyncAt || null,
      lastError: property?.channel?.lastError || null,
      sites: property ? await syncManagedSites(property) : [],
    });
  }
  res.json({
    success: true,
    configured: wubookService.isConfigured(),
    lcode: property?.channel?.wubookLcode || null,
    sites: property?.channel?.wubookOnboarding || [],
  });
});

// @POST /api/hotel/wubook/sites  { ota, otaHotelId } — the hotelier's only input
const startWubookSite = asyncHandler(async (req, res) => {
  if (managedMode()) return startManagedSite(req, res);
  if (!wubookService.isConfigured()) {
    res.status(503);
    throw new Error("Channel sync is being switched on for your account — we'll email you.");
  }
  const property = await ensureWubookProperty(req);
  try {
    require("../services/planLimits").assertChannelSlot(req.workspace, property, req.body?.ota);
  } catch (err) {
    // 402 + code "extra_channel_required" → the UI opens the $10/month checkout.
    return res.status(err.status || 402).json({
      success: false,
      message: err.message,
      code: err.code || "plan_limit",
      ota: err.ota || req.body?.ota,
      price: err.price,
    });
  }
  try {
    const site = await wubookService.startSiteConnection(property, req.body || {});
    if (site?.state === "awaiting_team") notifyTeamConnect(req, site).catch(() => {});
    res.json({ success: true, site });
  } catch (err) {
    res.status(err.status || 400);
    throw new Error(
      err.status ? err.message : "WuBook couldn't start this connection. Check the hotel ID and try again.",
    );
  }
});

/** Tell the Botlify team a hotel is waiting on a hand-connected site. */
async function notifyTeamConnect(req, site) {
  const ws = req.workspace;
  try {
    const { record } = require("../services/adminEvents");
    await record("channel_request", {
      message: `${ws.name} asked to connect ${site.name || site.ota}`,
      userId: req.user?._id,
      userEmail: req.user?.email || "",
      userName: req.user?.name || "",
      workspaceId: ws._id,
      meta: { ota: site.ota, name: site.name, otaHotelId: site.otaHotelId },
    });
  } catch {
    /* activity log is best-effort */
  }
  const to = process.env.ADMIN_NOTIFY_EMAIL;
  if (!to) return;
  const esc = (s) => String(s || "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);
  await require("../services/emailService").sendEmail({
    to,
    subject: `Connect ${site.name || site.ota} for ${ws.name}`,
    html: `<p><b>${esc(ws.name)}</b> (${esc(req.user?.email)}) wants <b>${esc(site.name || site.ota)}</b> connected.</p>
      <p>Their ID on that site: ${esc(site.otaHotelId) || "not given"}</p>
      <p>Connect it in the channel manager (Beds24), then mark it live in Admin → Channels.</p>`,
  });
}

// @GET /api/hotel/channels/catalog → every booking site a hotel can search,
// plus where this hotel stands (core sites included, extra channels paid/used).
const getChannelCatalog = asyncHandler(async (req, res) => {
  const otaCatalog = require("../config/otaCatalog");
  const { channelUsage } = require("../services/planLimits");
  const { workspaceAllowance } = require("../config/plans");
  const property = await resolveProperty(req);
  const u = channelUsage(req.workspace, property);
  const a = workspaceAllowance(req.workspace);
  const inf = (n) => (n === Infinity ? -1 : n);
  res.json({
    success: true,
    core: otaCatalog.CORE,
    other: otaCatalog.OTHER,
    extraPrice: 10,
    plan: { id: a.planId, name: a.planName },
    usage: { ...u, included: inf(u.included) },
  });
});

/** Pull all current + future bookings from a provider that supports it. Never throws. */
async function backfillBookings(svc, providerPropertyId) {
  if (typeof svc?.backfillBookings !== "function") return null;
  try {
    return await svc.backfillBookings(providerPropertyId);
  } catch (err) {
    logger.error("[hotel] booking backfill failed", { err: err.message, providerPropertyId });
    return { ok: false, reason: err.message };
  }
}

// ── Rates & restrictions on the booking sites ───────────────────────────────

async function ratesContext(req, res) {
  const roomType = await RoomType.findOne({ _id: req.params.roomId, workspaceId: req.workspace._id });
  if (!roomType) {
    res.status(404);
    throw new Error("Room not found");
  }
  const property = await Property.findById(roomType.propertyId);
  const channel = require("../services/channels").getProvider(property);
  return { roomType, property, channel: typeof channel?.setRates === "function" ? channel : null };
}

// @GET /api/hotel/rooms/:roomId/rates?from=YYYY-MM-DD&to=YYYY-MM-DD
// → what the booking sites sell per night (price, min stay, rooms left, closed)
const getRoomRates = asyncHandler(async (req, res) => {
  const { roomType, channel } = await ratesContext(req, res);
  if (!channel) return res.json({ success: true, connected: false, days: [] });
  const from = req.query.from || new Date().toISOString().slice(0, 10);
  const to = req.query.to || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  try {
    res.json({ success: true, connected: true, days: await channel.getRates(roomType, from, to) });
  } catch (err) {
    res.status(502);
    throw new Error("We couldn't read your booking-site prices just now. Please try again in a minute.");
  }
});

// @POST /api/hotel/rooms/:roomId/rates  { from, to, price?, minStay?, closed? }
// Sets the price / minimum stay / stop-sell for a date range on every site.
const setRoomRates = asyncHandler(async (req, res) => {
  const { roomType, channel } = await ratesContext(req, res);
  const b = req.body || {};
  const from = new Date(b.from), to = new Date(b.to || b.from);
  const today = new Date(new Date().toISOString().slice(0, 10));
  if (isNaN(from) || isNaN(to) || to < from || to < today || (to - from) / 86400000 > 730) {
    res.status(400);
    throw new Error("Pick a valid date range (up to 2 years, not in the past).");
  }
  if (b.price !== undefined && b.price !== null && b.price !== "" && !(Number(b.price) > 0)) {
    res.status(400);
    throw new Error("Enter a price above zero. A zero price would go live on your booking sites.");
  }
  if (!channel) {
    res.status(409);
    throw new Error("Your booking sites aren't connected yet, so there's nowhere to send prices.");
  }
  try {
    await channel.setRates(roomType, { from, to, price: b.price, minStay: b.minStay, closed: b.closed });
  } catch (err) {
    res.status(502);
    throw new Error(`Your booking sites didn't accept that change: ${err.message}`);
  }
  res.json({ success: true });
});

// @POST /api/hotel/wubook/sites/check — "I've approved it": finish now instead
// of waiting for the background job.
const checkWubookSites = asyncHandler(async (req, res) => {
  if (managedMode()) {
    const p = await resolveProperty(req);
    if (p?.channel?.beds24PropertyId) {
      try {
        await require("../services/hotel/connectionService").refreshConnectionState(p);
      } catch {
        /* provider hiccup: show what we have */
      }
    }
    const fresh = await resolveProperty(req);
    return res.json({ success: true, sites: fresh ? await syncManagedSites(fresh) : [] });
  }
  await wubookService.advanceOnboarding();
  const property = await resolveProperty(req);
  res.json({ success: true, sites: property?.channel?.wubookOnboarding || [] });
});

// ─── Email relay (Expedia / Trip.com guest messages) ───────────────────────

// @GET /api/hotel/email-relay → the hotel's inbound address + setup steps
const getEmailRelay = asyncHandler(async (req, res) => {
  const relay = require("../services/channels/emailRelayService");
  if (!relay.isConfigured()) return res.json({ success: true, configured: false });
  const property = await resolveProperty(req);
  if (!property) return res.json({ success: true, configured: true, address: null });
  const address = await relay.addressFor(property);
  const Conversation = require("../models/Conversation");
  const last = await Conversation.findOne({
    workspaceId: req.workspace._id,
    channelType: { $in: ["expedia", "trip_com"] },
    "metadata.ota.provider": "email",
  })
    .sort({ lastMessageAt: -1 })
    .select("channelType lastMessageAt")
    .lean();
  res.json({ success: true, configured: true, address, lastMessage: last || null });
});

// @POST /api/email/inbound?token=…  (public) — inbound email webhook (Brevo)
const handleInboundEmail = asyncHandler(async (req, res) => {
  const relay = require("../services/channels/emailRelayService");
  if (!relay.verifyWebhookToken(req.query.token)) return res.sendStatus(401);
  res.sendStatus(200); // ack fast
  try {
    const msgs = await relay.toOtaMessages(req.body || {});
    const otaMessages = require("../services/hotel/otaMessageService");
    for (const m of msgs) await otaMessages.ingest(m);
    if (msgs.length) logger.info(`[EmailRelay] ${msgs.length} guest email(s) ingested`);
  } catch (err) {
    logger.error("[EmailRelay] inbound processing failed", { err: err.message });
  }
});

// @POST /api/wubook/push?token=…  (public) — classic Wired push: {rcode, lcode}
const handleWubookPush = asyncHandler(async (req, res) => {
  if (!wubookService.verifyWebhookToken(req.query.token)) return res.sendStatus(401);
  res.sendStatus(200); // ack fast
  const { rcode, lcode } = { ...(req.query || {}), ...(req.body || {}) };
  try {
    await wubookService.handlePush({ rcode, lcode });
  } catch (err) {
    logger.error("[WuBook push] processing failed", { err: err.message });
  }
});

// @POST /api/wubook/webhook?token=…  (public) — Wired JSON notifications:
// new/updated guest message threads and reservation communications.
const handleWubookWebhook = asyncHandler(async (req, res) => {
  if (!wubookService.verifyWebhookToken(req.query.token)) return res.sendStatus(401);
  res.sendStatus(200);
  const what = wubookService.classifyWebhook(req.body || {});
  try {
    const otaMessages = require("../services/hotel/otaMessageService");
    if (what.kind === "thread") await otaMessages.syncThread("wubook", what.composite);
    else if (what.kind === "messages_unknown") await otaMessages.poll();
    else if (what.kind === "reservation" && what.rcode && what.lcode) await wubookService.handlePush(what);
    else if (what.kind === "send_failed") logger.warn("[WuBook webhook] message send failed", what.detail);
  } catch (err) {
    logger.error("[WuBook webhook] processing failed", { err: err.message });
  }
});

// ─── Zodomus connect ────────────────────────────────────────────────────────

// @GET /api/hotel/zodomus/channels — the OTAs our Zodomus account can connect.
const listZodomusChannels = asyncHandler(async (req, res) => {
  if (!zodomusService.isConfigured()) {
    res.status(503);
    throw new Error("Channel sync isn't switched on yet. Your AI still takes direct bookings.");
  }
  const channels = await zodomusService.listChannels();
  res.json({
    success: true,
    channels: channels.map((c) => ({
      channelId: c.id,
      name: c.name,
      ota: zodomusService.sourceFromChannel(c.name),
    })),
  });
});

// @POST /api/hotel/zodomus/connect — { ota, otaPropertyId, propertyId? }
// Activates the hotel's listing on that OTA and maps its rooms onto ours.
const connectZodomusChannel = asyncHandler(async (req, res) => {
  if (!zodomusService.isConfigured()) {
    res.status(503);
    throw new Error("Channel sync isn't switched on yet.");
  }
  const { ota, otaPropertyId } = req.body || {};
  if (!ota || !otaPropertyId) {
    res.status(400);
    throw new Error("Choose the booking site and enter your property ID on it.");
  }
  const property = await resolveProperty(req);
  if (!property) {
    res.status(404);
    throw new Error("Set up your property first.");
  }
  const clash = await Property.findOne({
    _id: { $ne: property._id },
    "channel.zodomus": { $elemMatch: { ota, otaPropertyId: String(otaPropertyId) } },
  });
  if (clash) {
    res.status(409);
    throw new Error("This listing is already connected to another account.");
  }
  const result = await zodomusService.connectChannel(property, {
    ota,
    otaPropertyId: String(otaPropertyId).trim(),
  });
  const fresh = await Property.findById(property._id);
  const sync = await refreshConnectionState(fresh).catch(() => null);
  res.json({ success: true, ...result, connection: sync });
});

// ─── Connection state ───────────────────────────────────────────────────────
//
// One place the UI can ask "where is my OTA connection, really?" — used by the
// onboarding review screen, the Today card and Settings. Deliberately reads
// stored state by default and only hits the provider on an explicit refresh,
// so a screen that polls doesn't hammer the channel manager.

/** The workspace's property — the one named by ?propertyId=, or the first. */
const resolveProperty = async (req) => {
  const q = { workspaceId: req.workspace._id };
  if (req.query.propertyId || req.body?.propertyId) {
    q._id = req.query.propertyId || req.body.propertyId;
  }
  return Property.findOne(q).sort({ createdAt: 1 });
};

/** Shape the state machine for the client, with everything the card needs. */
const connectionPayload = (property, sync, readiness) => ({
  propertyId: property._id,
  propertyName: property.name,
  provider: property.channel?.provider || "none",
  providerConfigured: !!(
    property.channel?.channexPropertyId ||
    property.channel?.beds24PropertyId ||
    property.channel?.wubookLcode ||
    property.channel?.zodomus?.length
  ),
  // The id of this property at its channel manager (WuBook lcode etc.) — lets
  // the dashboard offer "Re-sync rooms".
  providerPropertyId:
    property.channel?.wubookLcode ||
    property.channel?.channexPropertyId ||
    property.channel?.beds24PropertyId ||
    null,
  linkedSites: (property.channel?.wubookChannels || []).map((c) => ({ ota: c.ota, name: c.name })),
  state: sync?.state || "not_started",
  message: sync?.message || "",
  otaStatus: sync?.otaStatus || [],
  connectedOtas: property.channel?.connectedOtas || [],
  requestedOtas: property.channel?.requestedOtas || [],
  readyToActivate: readiness ? readiness.ready : !!sync?.readyToActivate,
  blockers: readiness ? readiness.blockers : sync?.blockers || [],
  // Lets the card say "Imported — 12 rooms" instead of a bare "Imported".
  roomCount: readiness?.roomCount ?? undefined,
  lastCheckedAt: sync?.lastCheckedAt || null,
  lastSyncAt: property.channel?.lastSyncAt || null,
});

// @GET /api/hotel/connection — stored state + freshly evaluated readiness.
// Readiness is recomputed on every read because it depends on rooms the owner
// may have just edited in another tab; provider state is not, because that
// costs a network call.
const getConnection = asyncHandler(async (req, res) => {
  const property = await resolveProperty(req);
  if (!property) {
    return res.json({
      success: true,
      connection: {
        state: "not_started",
        message: "Add your property to get started.",
        otaStatus: [],
        blockers: [],
        readyToActivate: false,
      },
    });
  }
  const readiness = await evaluateReadiness(property);
  res.json({
    success: true,
    connection: connectionPayload(property, property.channel?.sync, readiness),
  });
});

// @POST /api/hotel/connection/refresh — force a provider re-check (owner).
const refreshConnection = asyncHandler(async (req, res) => {
  const property = await resolveProperty(req);
  if (!property) {
    res.status(404);
    throw new Error("No property to check yet.");
  }
  // "Resync now": also re-read every current and future booking.
  const live = require("../services/channels").getProvider(property);
  const providerId = property.channel?.beds24PropertyId;
  if (live && providerId) await backfillBookings(live, providerId);
  const sync = await refreshConnectionState(property);
  // Re-read readiness rather than trusting the snapshot: it's cheap, and it
  // carries the room count the card needs.
  const readiness = await evaluateReadiness(property);
  res.json({
    success: true,
    connection: connectionPayload(property, sync, readiness),
  });
});

// ─── Import by OTA id ───────────────────────────────────────────────────────
//
// @POST /api/hotel/connection/import
// body { provider?, otaPropertyId?, providerPropertyId? }
//
// The hotelier's mental model is "my Booking.com hotel ID is 1234567". The
// provider's model is its own property id. When we're given the provider id we
// import directly. When we're only given an OTA id we try to match it against
// what the provider's property list actually exposes — and when that can't be
// done we say so plainly rather than guessing, because importing the WRONG
// hotel is far worse than asking one more question.

/** Which provider to use: the one asked for, else whichever is configured. */
const pickProvider = (requested) => {
  if (requested === "channex") {
    return channexService.isConfigured() ? { name: "channex", svc: channexService } : null;
  }
  if (requested === "beds24") {
    return beds24Service.isConfigured() ? { name: "beds24", svc: beds24Service } : null;
  }
  if (channexService.isConfigured()) return { name: "channex", svc: channexService };
  if (beds24Service.isConfigured()) return { name: "beds24", svc: beds24Service };
  return null;
};

/**
 * Try to find the provider property that corresponds to an OTA property id.
 *
 * What we can honestly match on: an exact id match against the provider's own
 * property id (many hoteliers paste that), and any external/OTA id fields the
 * provider's list payload happens to carry. Neither provider documents a
 * Booking.com hotel-id field, so this frequently returns null — by design, the
 * caller then asks the hotelier to pick from the list instead of us importing
 * a hotel we merely suspect is theirs.
 */
const resolveByOtaId = (list, otaPropertyId, providerName) => {
  const needle = String(otaPropertyId).trim().toLowerCase();
  if (!needle) return null;

  const idOf = (p) => String(providerName === "beds24" ? p.id : p.id ?? "");

  // 1. The id IS the provider id (very common — people paste what they have).
  const direct = list.find((p) => idOf(p).toLowerCase() === needle);
  if (direct) return direct;

  // 2. Any field on the payload that looks like an external/OTA identifier.
  //    Scanned rather than hardcoded because the shape differs per provider
  //    and per how the account was set up.
  const EXTERNAL_KEYS = [
    "external_id",
    "externalId",
    "ota_id",
    "otaId",
    "booking_com_id",
    "bookingComId",
    "hotel_id",
    "hotelId",
    "propertyCode",
    "code",
  ];
  const scan = list.find((p) =>
    EXTERNAL_KEYS.some(
      (k) => p?.[k] != null && String(p[k]).trim().toLowerCase() === needle,
    ),
  );
  return scan || null;
};

const importByConnection = asyncHandler(async (req, res) => {
  const {
    provider: wanted,
    otaPropertyId,
    providerPropertyId,
    requestedOtas,
  } = req.body || {};

  const chosen = pickProvider(wanted);
  if (!chosen) {
    res.status(503);
    throw new Error(
      "Channel sync isn't switched on for your account yet. Add your rooms manually — " +
        "we'll connect your channels for you in the background.",
    );
  }
  const { name, svc } = chosen;

  // Beds24 = managed mode: every hotel lives in ONE Botlify-owned account, so
  // a hotel must never search or pick properties there (it would see other
  // hotels). The Botlify team links it (Admin → Channels → Beds24); the hotel
  // just hears that it's in progress.
  if (name === "beds24") {
    const mine = await resolveProperty(req);
    if (mine?.channel?.beds24PropertyId) {
      return res.json({ success: true, resolved: true, provider: name, property: mine, managed: true });
    }
    notifyTeamConnect(req, {
      ota: "setup",
      name: "channel manager setup (create + link the Beds24 property)",
      otaHotelId: [otaPropertyId, ...(Array.isArray(requestedOtas) ? requestedOtas : [])].filter(Boolean).join(", "),
    }).catch(() => {});
    return res.json({
      success: true,
      resolved: false,
      managed: true,
      provider: name,
      choices: [],
      message:
        "Our team is setting up your booking-site connection. Your rooms, rates and bookings will appear here automatically, usually within one working day. We'll email you when it's ready.",
    });
  }

  // Resolve which provider-side property we're importing.
  let targetId = providerPropertyId ? String(providerPropertyId) : null;
  let choices = null;

  if (!targetId) {
    if (!otaPropertyId) {
      res.status(400);
      throw new Error("Enter your hotel ID, or pick your property from the list.");
    }
    let list = [];
    try {
      list = await svc.listProperties();
    } catch (err) {
      logger.warn(`[hotel] ${name} listProperties failed`, { err: err.message });
      res.status(502);
      throw new Error(
        "We couldn't reach your channel manager just now. Please try again in a moment.",
      );
    }
    const match = resolveByOtaId(list, otaPropertyId, name);
    if (match) {
      targetId = String(match.id);
    } else {
      // Honest failure. Neither provider exposes a Booking.com hotel-id field
      // we can look up, so rather than importing a hotel we merely suspect is
      // theirs, we hand back what we CAN see and let them pick. Returned as a
      // 200 with resolved:false — it's a normal branch of the flow, not an
      // error, and the error middleware would strip `choices` off a thrown one.
      choices = list.map((p) => ({
        providerPropertyId: String(p.id),
        name: p.title || p.name || p.propertyName || "Property",
        city: p.city || "",
        country: p.country || "",
        rooms: Array.isArray(p.roomTypes) ? p.roomTypes.length : undefined,
      }));
      return res.json({
        success: true,
        resolved: false,
        provider: name,
        choices,
        message: choices.length
          ? "We couldn't match that hotel ID to a property on your channel account — " +
            "pick your property below and we'll bring it across."
          : "We couldn't find any properties on your channel account yet. Once your OTA " +
            "listing is linked to the channel manager it'll show up here.",
      });
    }
  }

  // Don't let one workspace hijack another's connected hotel.
  // Per-provider id fields: a ternary would silently route any future provider
  // into the Beds24 field and corrupt the ownership check, so map explicitly and
  // fail loudly on a provider we don't have a field for.
  const ID_FIELDS = {
    channex: "channel.channexPropertyId",
    beds24: "channel.beds24PropertyId",
  };
  const idField = ID_FIELDS[name];
  if (!idField) {
    res.status(500);
    throw new Error(`No property-id field configured for provider "${name}".`);
  }
  const existing = await Property.findOne({
    [idField]: targetId,
    workspaceId: { $ne: req.workspace._id },
  });
  if (existing) {
    res.status(409);
    throw new Error("This property is already connected to another account.");
  }

  const { property, roomTypes } = await svc.importProperty(
    req.workspace._id,
    targetId,
  );

  // The hotelier told us every channel they sell on, not just the one we
  // imported from. Record the rest so the connection tracker knows what it is
  // waiting for and the dashboard can report each one honestly.
  if (Array.isArray(requestedOtas) && requestedOtas.length) {
    try {
      property.channel.requestedOtas = requestedOtas
        .map((o) => String(o).trim())
        .filter(Boolean);
      await property.save();
    } catch (err) {
      logger.warn("[hotel] could not record requested OTAs", {
        err: err.message,
      });
    }
  }

  // Bring in every booking the hotel already has, so our calendar starts out
  // equal to the channel manager's (rooms already sold must not look free).
  const bookings = await backfillBookings(svc, targetId);

  // Best-effort webhook — a missed registration is covered by the poll job.
  try {
    await svc.registerWebhook(targetId);
  } catch (err) {
    logger.warn(`[hotel] ${name} webhook registration failed`, {
      err: err.message,
    });
  }

  // Give the caller the real state immediately, so the review screen can show
  // blockers (a room with no rate) the moment the import lands.
  let connection = null;
  try {
    const sync = await refreshConnectionState(property);
    const readiness = await evaluateReadiness(property);
    connection = connectionPayload(property, sync, readiness);
  } catch (err) {
    logger.warn("[hotel] post-import connection refresh failed", {
      err: err.message,
    });
  }

  res.json({
    success: true,
    resolved: true,
    provider: name,
    property,
    roomTypes,
    connection,
    bookings,
  });
});

// ─── Room types ─────────────────────────────────────────────────────────────

// @GET /api/hotel/properties/:id/rooms
const listRoomTypes = asyncHandler(async (req, res) => {
  const roomTypes = await RoomType.find({
    propertyId: req.params.id,
    workspaceId: req.workspace._id,
  }).sort({ createdAt: 1 });
  res.json({ success: true, roomTypes });
});

// @POST /api/hotel/properties/:id/rooms
const createRoomType = asyncHandler(async (req, res) => {
  const property = await Property.findOne({
    _id: req.params.id,
    workspaceId: req.workspace._id,
  });
  if (!property) {
    res.status(404);
    throw new Error("Property not found");
  }
  const b = req.body || {};
  if (!b.name) {
    res.status(400);
    throw new Error("Room name is required");
  }
  try {
    await require("../services/planLimits").assertRoomCapacity(
      req.workspace,
      property._id,
      Math.max(1, Number(b.unitsCount) || 1),
    );
  } catch (err) {
    res.status(err.status || 402);
    throw err;
  }
  const roomType = await RoomType.create({
    workspaceId: req.workspace._id,
    propertyId: property._id,
    name: b.name,
    description: b.description || "",
    unitsCount: Math.max(1, Number(b.unitsCount) || 1),
    maxAdults: Number(b.maxAdults) || 2,
    maxChildren: Number(b.maxChildren) || 0,
    maxOccupancy:
      Number(b.maxOccupancy) ||
      (Number(b.maxAdults) || 2) + (Number(b.maxChildren) || 0),
    bedConfig: b.bedConfig || "",
    baseRate: Number(b.baseRate) || 0,
    currency: b.currency || property.currency || "USD",
    amenities: Array.isArray(b.amenities) ? b.amenities : [],
    baseOccupancy: Number(b.baseOccupancy) || 2,
    extraGuestFee: Number(b.extraGuestFee) || 0,
    ...(b.breakfast ? { breakfast: b.breakfast } : {}),
    ...(b.cancellation ? { cancellation: b.cancellation } : {}),
    ...(b.bathroom ? { bathroom: b.bathroom } : {}),
    ...(b.smokingAllowed !== undefined
      ? { smokingAllowed: !!b.smokingAllowed }
      : {}),
    photos: Array.isArray(b.photos)
      ? b.photos.map((p, i) =>
          typeof p === "string" ? { url: p, position: i } : p,
        )
      : [],
  });
  res.status(201).json({ success: true, roomType });
});

// @PUT /api/hotel/rooms/:roomId
const updateRoomType = asyncHandler(async (req, res) => {
  const allowed = [
    "name",
    "description",
    "unitsCount",
    "maxAdults",
    "maxChildren",
    "maxOccupancy",
    "bedConfig",
    "baseRate",
    "currency",
    "amenities",
    "photos",
    "active",
    "sizeSqm",
    "baseOccupancy",
    "extraGuestFee",
    "breakfast",
    "cancellation",
    "bathroom",
    "smokingAllowed",
  ];
  const update = {};
  for (const k of allowed) {
    if (req.body[k] !== undefined) update[k] = req.body[k];
  }
  // Growing a room type (or switching one back on) must fit the plan.
  if (update.unitsCount !== undefined || update.active === true) {
    const current = await RoomType.findOne({ _id: req.params.roomId, workspaceId: req.workspace._id }).lean();
    if (current && update.active !== false) {
      const nextUnits = Math.max(1, Number(update.unitsCount ?? current.unitsCount) || 1);
      const grows = nextUnits > (Number(current.unitsCount) || 1) || (current.active === false && update.active === true);
      if (grows) {
        try {
          await require("../services/planLimits").assertRoomCapacity(req.workspace, current.propertyId, nextUnits, current._id);
        } catch (err) {
          res.status(err.status || 402);
          throw err;
        }
      }
    }
  }
  const roomType = await RoomType.findOneAndUpdate(
    { _id: req.params.roomId, workspaceId: req.workspace._id },
    { $set: update },
    { new: true },
  );
  if (!roomType) {
    res.status(404);
    throw new Error("Room not found");
  }
  res.json({ success: true, roomType });
});

// ─── Availability ───────────────────────────────────────────────────────────

// @GET /api/hotel/rooms/:roomId/availability?from=2026-09-01&days=30
const roomAvailability = asyncHandler(async (req, res) => {
  const roomType = await RoomType.findOne({
    _id: req.params.roomId,
    workspaceId: req.workspace._id,
  });
  if (!roomType) {
    res.status(404);
    throw new Error("Room not found");
  }
  const from = toDay(req.query.from) || toDay(new Date());
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  const nights = await nightlyAvailability(roomType, from, days);
  res.json({ success: true, unitsCount: roomType.unitsCount, nights });
});

// @GET /api/hotel/rooms/:roomId/check?checkIn=..&checkOut=..
const checkRange = asyncHandler(async (req, res) => {
  const roomType = await RoomType.findOne({
    _id: req.params.roomId,
    workspaceId: req.workspace._id,
  });
  if (!roomType) {
    res.status(404);
    throw new Error("Room not found");
  }
  const result = await getAvailableUnits(
    roomType,
    req.query.checkIn,
    req.query.checkOut,
  );
  res.json({ success: true, ...result });
});

// ─── Bookings ───────────────────────────────────────────────────────────────

// @GET /api/hotel/bookings?status=&source=&from=&to=&page=
const listBookings = asyncHandler(async (req, res) => {
  const q = { workspaceId: req.workspace._id };
  if (req.query.status) q.status = req.query.status;
  if (req.query.source) q.source = req.query.source;
  if (req.query.propertyId) q.propertyId = req.query.propertyId;
  // Free-text search over guest name, phone and booking code. Phone matching is
  // separator-tolerant because guestPhone is stored exactly as the guest typed
  // it ("+62 812 3456" must match a search for "628123456").
  const term = String(req.query.search || req.query.query || "").trim();
  if (term) {
    const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const digits = term.replace(/\D/g, "");
    const or = [
      { guestName: new RegExp(esc, "i") },
      { code: new RegExp(esc, "i") },
      { guestEmail: new RegExp(esc, "i") },
    ];
    if (digits.length >= 4) {
      // Allow any separators between the digits the caller typed.
      or.push({ guestPhone: new RegExp(digits.split("").join("[^0-9]*"), "i") });
    }
    q.$or = or;
  }
  // Resolve the booking(s) tied to a chat, so the inbox can show booking
  // context beside the conversation.
  if (req.query.contactId) q.contactId = req.query.contactId;
  if (req.query.conversationId) q.conversationId = req.query.conversationId;
  if (req.query.from || req.query.to) {
    q.checkIn = {};
    if (req.query.from) q.checkIn.$gte = toDay(req.query.from);
    if (req.query.to) q.checkIn.$lte = toDay(req.query.to);
  }
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Number(req.query.limit) || 25);
  const [bookings, total] = await Promise.all([
    HotelBooking.find(q)
      .sort({ checkIn: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate("roomTypeId", "name")
      .populate("propertyId", "name"),
    HotelBooking.countDocuments(q),
  ]);
  res.json({ success: true, bookings, total, page, pages: Math.ceil(total / limit) });
});

// @POST /api/hotel/bookings — manual booking from the dashboard
const createManualBooking = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const result = await createBooking({
    workspace: req.workspace,
    propertyId: b.propertyId,
    roomTypeId: b.roomTypeId,
    checkIn: b.checkIn,
    checkOut: b.checkOut,
    guestName: b.guestName,
    guestPhone: b.guestPhone,
    guestEmail: b.guestEmail,
    adults: Number(b.adults) || 2,
    children: Number(b.children) || 0,
    unitsBooked: Math.max(1, Number(b.unitsBooked) || 1),
    source: "manual",
    specialRequests: b.specialRequests || "",
    nightlyRate: b.nightlyRate !== undefined ? Number(b.nightlyRate) : null,
  });
  if (!result.ok) {
    res.status(400);
    const why = {
      no_availability: "That room is no longer free for those dates (it may have just been booked on a booking site).",
      channel_unreachable: "We couldn't confirm live availability with your booking sites just now, so nothing was booked. Please try again in a minute.",
      past_date: "Check-in can't be in the past.",
      checkout_before_checkin: "Check-out must be after check-in.",
      invalid_dates: "Those dates don't look right.",
    };
    throw new Error(why[result.reason] || `Could not create booking: ${result.reason}`);
  }
  res.status(201).json({ success: true, booking: result.booking });
});

// @PATCH /api/hotel/bookings/:id/status — { status, reason? }
const updateBookingStatus = asyncHandler(async (req, res) => {
  const { status, reason } = req.body;
  if (status === "cancelled") {
    const result = await cancelBooking(req.params.id, {
      reason: reason || "cancelled from dashboard",
      workspaceId: req.workspace._id,
    });
    if (!result.ok) {
      res.status(404);
      throw new Error("Booking not found");
    }
    return res.json({ success: true, booking: result.booking });
  }
  if (!["confirmed", "completed", "no_show", "pending"].includes(status)) {
    res.status(400);
    throw new Error("Invalid status");
  }
  const booking = await HotelBooking.findOneAndUpdate(
    { _id: req.params.id, workspaceId: req.workspace._id },
    { $set: { status } },
    { new: true },
  );
  if (!booking) {
    res.status(404);
    throw new Error("Booking not found");
  }
  res.json({ success: true, booking });
});

// ─── Channex inbound webhook (public route) ─────────────────────────────────

// @POST /api/channex/webhook?token=...
const handleChannexWebhook = asyncHandler(async (req, res) => {
  if (!channexService.verifyWebhookToken(req.query.token)) {
    logger.warn("[Channex webhook] bad token — dropping");
    return res.sendStatus(401);
  }
  res.sendStatus(200); // ack fast, process async

  const payload = req.body || {};
  const event = String(payload.event || payload.event_type || "").toLowerCase();
  logger.info(`[Channex webhook] event=${event}`);
  // Guest message in a Booking.com / Airbnb / Expedia inbox → re-read that
  // thread now (the 1-minute poll is the safety net). Checked before the
  // booking branch because message payloads also carry a booking_id.
  if (event.includes("message")) {
    const p = payload.payload || payload;
    const threadId =
      p.message_thread_id || p.thread_id || p.message_thread?.id || p.message?.message_thread_id;
    try {
      const otaMessages = require("../services/hotel/otaMessageService");
      if (threadId) await otaMessages.syncThread("channex", threadId);
      else await otaMessages.poll();
    } catch (err) {
      logger.error("[Channex webhook] message sync failed", { err: err.message });
    }
    return;
  }
  if (
    event.includes("booking") ||
    payload?.payload?.booking_id ||
    payload?.booking_id
  ) {
    try {
      await channexService.handleBookingEvent(payload);
    } catch (err) {
      logger.error("[Channex webhook] processing failed", { err: err.message });
    }
  }
});

// ─── Beds24 inbound webhook (public route) ──────────────────────────────────

// @POST /api/beds24/webhook?token=...
// Beds24 posts the booking itself as JSON in the body, so there's usually no
// follow-up API call. Two flavours arrive on this URL depending on which
// webhook the hotel enabled: the BOOKING webhook (a booking object) and the
// INVENTORY one ({roomId, propId, action:"SYNC_ROOM"}), which only says "this
// room changed" and carries no booking to ingest — we ack and ignore it.
const handleBeds24Webhook = asyncHandler(async (req, res) => {
  if (!beds24Service.verifyWebhookToken(req.query.token)) {
    logger.warn("[Beds24 webhook] bad token — dropping");
    return res.sendStatus(401);
  }
  res.sendStatus(200); // ack fast, process async

  const payload = req.body || {};
  if (payload.action === "SYNC_ROOM") {
    logger.info(`[Beds24 webhook] inventory sync room=${payload.roomId}`);
    return;
  }
  try {
    await beds24Service.handleBookingEvent(payload);
  } catch (err) {
    logger.error("[Beds24 webhook] processing failed", { err: err.message });
  }
});

module.exports = {
  getRoomRates,
  setRoomRates,
  getChannelCatalog,
  listProperties,
  createProperty,
  updateProperty,
  listChannexProperties,
  importChannexProperty,
  listBeds24Properties,
  importBeds24Property,
  listZodomusChannels,
  connectZodomusChannel,
  wubookStatus,
  importWubookProperty,
  listWubookSites,
  startWubookSite,
  checkWubookSites,
  getEmailRelay,
  handleInboundEmail,
  handleWubookPush,
  handleWubookWebhook,
  getConnection,
  refreshConnection,
  importByConnection,
  listRoomTypes,
  createRoomType,
  updateRoomType,
  roomAvailability,
  checkRange,
  listBookings,
  createManualBooking,
  updateBookingStatus,
  handleChannexWebhook,
  handleBeds24Webhook,
};
