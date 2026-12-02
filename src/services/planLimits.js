/**
 * planLimits — the three things a plan limits: rooms, OTA channels, staff
 * logins (config/plans.js → workspaceAllowance). Each assert throws an Error
 * with status 402 and a plain-language message that names the fix (upgrade or
 * buy an extra channel), which the controllers pass straight to the UI.
 *
 * Lifetime/comped workspaces are unlimited. Limits are only checked when the
 * hotel ADDS something, never retroactively, so nobody is locked out.
 */
const RoomType = require("../models/RoomType");
const { workspaceAllowance } = require("../config/plans");
const otaCatalog = require("../config/otaCatalog");

// connectedOtas (older providers) use short keys; map them onto catalog keys.
const LEGACY_KEYS = { booking: "booking_com", trip: "trip_com", ctrip: "trip_com" };

const limitError = (message, extra = {}) =>
  Object.assign(new Error(message), { status: 402, code: "plan_limit", ...extra });

/** OTAs this property already uses (connected or being connected). */
function channelsInUse(property) {
  const ch = property?.channel || {};
  const set = new Set();
  for (const o of ch.wubookOnboarding || []) if (o.state !== "error") set.add(o.ota);
  for (const o of ch.connectedOtas || []) if (o && o !== "other_ota") set.add(LEGACY_KEYS[o] || o);
  return set;
}

/**
 * Channel usage against the plan. The plan covers a number of booking sites
 * (Starter 2, Pro 5, Business all); every site beyond that needs one paid
 * extra channel ($10/month). `adding` = an OTA key about to be connected.
 */
function channelUsage(workspace, property, adding = null) {
  const a = workspaceAllowance(workspace);
  const used = channelsInUse(property);
  if (adding) used.add(adding);
  let core = 0;
  let other = 0;
  for (const k of used) (otaCatalog.isCore(k) ? core++ : other++);
  const included = a.otaChannels; // Infinity for lifetime
  const extraNeeded = included === Infinity ? 0 : Math.max(0, core - included) + other;
  const extraPaid = a.extraChannels || 0;
  return {
    core,
    other,
    included,
    extraNeeded,
    extraPaid,
    extraFree: Math.max(0, extraPaid - extraNeeded),
    unlimited: included === Infinity,
  };
}

/**
 * Throws (402, code "extra_channel_required") if connecting `ota` needs one
 * more paid extra channel than the workspace has. The UI answers that by
 * opening the $10/month checkout for this site.
 */
function assertChannelSlot(workspace, property, ota) {
  if (channelsInUse(property).has(ota)) return; // reconnecting a site you already have is free
  const u = channelUsage(workspace, property, ota);
  if (u.unlimited || u.extraNeeded <= u.extraPaid) return;
  const a = workspaceAllowance(workspace);
  const site = otaCatalog.nameOf(ota, "This booking site");
  const upgrade =
    a.planId === "hotel_starter"
      ? " or upgrade to Pro for 5 sites"
      : a.planId === "hotel_pro"
        ? ` or upgrade to Business for all ${otaCatalog.TOTAL}`
        : "";
  const message = `Your ${a.planName} plan includes ${u.included} booking site${u.included === 1 ? "" : "s"}. Add ${site} for $10/month${upgrade}.`;
  throw Object.assign(limitError(message, { limit: "otaChannels", allowed: u.included, used: u.core }), {
    code: "extra_channel_required",
    ota,
    price: 10,
  });
}

/**
 * Throws if the property's total rooms (sum of unitsCount over active room
 * types) would exceed the plan. `nextUnits` replaces `excludeRoomId`'s count.
 */
async function assertRoomCapacity(workspace, propertyId, nextUnits, excludeRoomId = null) {
  const a = workspaceAllowance(workspace);
  if (a.rooms === Infinity) return;
  const q = { propertyId, active: { $ne: false } };
  if (excludeRoomId) q._id = { $ne: excludeRoomId };
  const rows = await RoomType.find(q).select("unitsCount").lean();
  const total = rows.reduce((n, r) => n + (Number(r.unitsCount) || 1), 0) + (Number(nextUnits) || 0);
  if (total > a.rooms) {
    const next = a.planId === "hotel_starter" ? "Pro (up to 30 rooms)" : a.planId === "hotel_pro" ? "Business (up to 60 rooms)" : null;
    throw limitError(
      next
        ? `Your ${a.planName} plan covers up to ${a.rooms} rooms (this would make ${total}). Upgrade to ${next}.`
        : `Your plan covers up to ${a.rooms} rooms (this would make ${total}). Contact us for custom pricing.`,
      { limit: "rooms", allowed: a.rooms, used: total },
    );
  }
}

/** Throws if inviting one more person would exceed the plan's staff logins. */
function assertSeat(workspace) {
  const a = workspaceAllowance(workspace);
  if (a.teamSeats === Infinity) return;
  const now = Date.now();
  const pending = (workspace.pendingInvites || []).filter((i) => !i.expiresAt || new Date(i.expiresAt).getTime() > now).length;
  const used = 1 + (workspace.members || []).length + pending; // owner + staff + open invites
  if (used + 1 > a.teamSeats) {
    throw limitError(
      a.teamSeats <= 1
        ? "The Starter plan includes 1 login. Upgrade to Pro to invite up to 2 staff."
        : `Your ${a.planName} plan includes ${a.teamSeats} logins. Upgrade to Business for unlimited staff.`,
      { limit: "teamSeats", allowed: a.teamSeats, used },
    );
  }
}

module.exports = { assertChannelSlot, assertRoomCapacity, assertSeat, channelsInUse, channelUsage };
