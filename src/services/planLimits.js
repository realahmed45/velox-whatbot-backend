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

const limitError = (message, extra = {}) =>
  Object.assign(new Error(message), { status: 402, code: "plan_limit", ...extra });

/** OTAs this property already uses (connected or being connected). */
function channelsInUse(property) {
  const ch = property?.channel || {};
  const set = new Set();
  for (const o of ch.wubookOnboarding || []) if (o.state !== "error") set.add(o.ota);
  for (const o of ch.connectedOtas || []) if (o && o !== "other_ota") set.add(o);
  return set;
}

/** Throws if connecting `ota` would go over the plan's channel allowance. */
function assertChannelSlot(workspace, property, ota) {
  const a = workspaceAllowance(workspace);
  if (a.otaChannels === Infinity) return;
  const used = channelsInUse(property);
  if (used.has(ota)) return; // reconnecting a site you already have is free
  if (used.size >= a.otaChannels) {
    const starter = a.planId === "hotel_starter";
    throw limitError(
      starter
        ? `Your Starter plan includes ${a.otaChannels} booking channel${a.otaChannels === 1 ? "" : "s"}. Add an extra channel for $10/month, or upgrade to Pro for all 4.`
        : `Your plan includes ${a.otaChannels} booking channels. Upgrade to add more.`,
      { limit: "otaChannels", allowed: a.otaChannels, used: used.size },
    );
  }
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

module.exports = { assertChannelSlot, assertRoomCapacity, assertSeat, channelsInUse };
