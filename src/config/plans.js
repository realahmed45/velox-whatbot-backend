/**
 * Botlify — Plan catalog (source of truth)
 *
 * Botlify is the AI channel manager for hotels: OTA sync (Booking.com, Airbnb,
 * Trip.com, Expedia) + AI guest messaging. Three plans, billed through Creem,
 * NO per-booking charges (Dec 2026):
 *
 *   hotel_starter   $49/mo  · $490/yr   up to 10 rooms, 2 OTA channels, 1 login
 *   hotel_pro       $89/mo  · $890/yr   11–30 rooms,  5 booking sites,  3 logins
 *   hotel_business  $139/mo · $1,390/yr 31–60 rooms,  all 6 sites,      unlimited
 *
 * 60+ rooms / multiple properties → "Contact us" (no fourth plan).
 * Booking sites come from config/otaCatalog.js (the 6 that work in both
 * Beds24 and Nobeds). Add-on: any site beyond the plan's count, $10/mo each.
 * Yearly = 2 months free. 3-day trial, card upfront (configured on Creem).
 */

const FEATURES = {
  // Messaging channels
  CHANNEL_INSTAGRAM: "channel_instagram",
  CHANNEL_WHATSAPP: "channel_whatsapp",
  // TikTok: posting/analytics only — the provider has no TikTok DM API, so it
  // cannot carry the concierge. Kept for a future posting feature.
  CHANNEL_TIKTOK: "channel_tiktok",
  // Hotel core
  HOTEL_BOOKINGS: "hotel_bookings", // multi-night stay booking engine
  OTA_SYNC: "ota_sync", // Booking.com/Airbnb via Channex (free sync — the hook)
  TRANSFERS: "transfers", // airport pickup/dropoff
  // AI + inbox
  AI_BOT: "ai_bot",
  AI_PREMIUM: "ai_premium",
  TEAM_INBOX: "team_inbox",
  BUSINESS_HOURS: "business_hours",
  FALLBACK_AUTO_REPLY: "fallback_auto_reply",
  CONVERSATION_STARTERS: "conversation_starters",
  // Marketing extras kept from the IG product (still useful for hotels)
  POST_COMMENT_KEYWORD: "post_comment_keyword",
  DM_KEYWORD: "dm_keyword",
  WELCOME_DM: "welcome_dm",
  STORY_REPLY: "story_reply",
  STORY_MENTION: "story_mention",
  SHARE_TO_STORY: "share_to_story",
  REF_URL: "ref_url",
  LIVE_COMMENT: "live_comment",
  BROADCAST: "broadcast",
  DRIP_CAMPAIGNS: "drip_campaigns",
  ANALYTICS_ADVANCED: "analytics_advanced",
  REMOVE_BRANDING: "remove_branding",
  CUSTOM_DOMAIN: "custom_domain",
  // Legacy (kept so old plan records resolve; no hotel plan grants it)
  SMART_ORDERS: "smart_orders",
};

// Every feature the hotel product ships. Both plans get all of it for now —
// once the free plan is retired, this list simply lives on hotel_pro.
const hotelFeatures = [
  // WhatsApp, TikTok and transfers are hidden for now (see config/features.js).
  // WhatsApp stays granted so an existing connection keeps working.
  FEATURES.CHANNEL_WHATSAPP,
  FEATURES.HOTEL_BOOKINGS,
  FEATURES.OTA_SYNC,
  FEATURES.AI_BOT,
  FEATURES.AI_PREMIUM,
  FEATURES.TEAM_INBOX,
  FEATURES.BUSINESS_HOURS,
  FEATURES.FALLBACK_AUTO_REPLY,
  FEATURES.CONVERSATION_STARTERS,
  FEATURES.POST_COMMENT_KEYWORD,
  FEATURES.DM_KEYWORD,
  FEATURES.WELCOME_DM,
  FEATURES.STORY_REPLY,
  FEATURES.STORY_MENTION,
  FEATURES.SHARE_TO_STORY,
  FEATURES.REF_URL,
  FEATURES.LIVE_COMMENT,
  FEATURES.BROADCAST,
  FEATURES.DRIP_CAMPAIGNS,
  FEATURES.ANALYTICS_ADVANCED,
];

const hotelLimits = (rooms, otaChannels, teamSeats) => ({
  messages: -1,
  contacts: -1,
  flows: -1,
  aiRepliesPerDay: -1,
  properties: 1,
  smartOrdersPerMonth: 0,
  rooms, // physical rooms / units across all room types
  otaChannels, // booking sites connected through the channel manager
  teamSeats, // staff logins INCLUDING the owner (-1 = unlimited)
});

// The only add-on: one extra booking channel, $10/month each, on every plan.
// It pays for (a) any booking site beyond the core four (Agoda, Vrbo, …) and
// (b) Starter's 3rd and 4th core site. Each is its own Creem subscription.
const ADDONS = {
  extra_channel: {
    id: "extra_channel",
    name: "Extra booking channel",
    priceMonthly: 10,
    currency: "USD",
    plans: ["hotel_starter", "hotel_pro", "hotel_business"],
    max: 4, // Starter 2 + 4 = all 6 sites
  },
};

const PLANS = {
  // ─── "free" = NO active subscription ────────────────────
  // A workspace that hasn't picked a plan yet (or whose subscription ended).
  // Grants nothing; the app paywalls until a plan is chosen.
  free: {
    id: "free",
    name: "No plan",
    tagline: "Choose a plan to unlock Botlify",
    channel: "all",
    priceMonthly: 0,
    priceAnnual: 0,
    currency: "USD",
    usd: 0,
    trialDays: 3,
    limits: {
      messages: 0,
      contacts: 0,
      flows: 0,
      teamSeats: 1,
      aiRepliesPerDay: 0,
      properties: 0,
      smartOrdersPerMonth: 0,
    },
    features: [],
    highlights: ["Choose a plan to get started"],
  },

  // ─── Hotel plans ────────────────────────────────────────
  hotel_starter: {
    id: "hotel_starter",
    name: "Starter",
    tagline: "Small guesthouses and boutique hotels",
    channel: "all",
    priceMonthly: 49,
    priceAnnual: 490, // 2 months free
    currency: "USD",
    usd: 49,
    trialDays: 3,
    roomsLabel: "Up to 10 rooms",
    limits: hotelLimits(10, 2, 1),
    channelsLabel: "2 booking sites",
    features: [...hotelFeatures],
    onboarding: "Self-serve",
    support: "Email",
    highlights: [
      "Up to 10 rooms",
      "2 booking sites (e.g. Booking.com + Airbnb), more for $10/month each",
      "AI guest messaging: Booking.com ✓ Airbnb ✓ · Expedia, Trip.com (coming soon)",
      "Replies in every language",
      "1 staff login",
      "Self-serve onboarding · email support",
    ],
  },
  hotel_pro: {
    id: "hotel_pro",
    name: "Pro",
    tagline: "Typical small hotels",
    channel: "all",
    priceMonthly: 89,
    priceAnnual: 890,
    currency: "USD",
    usd: 89,
    trialDays: 3,
    recommended: true,
    roomsLabel: "11–30 rooms",
    limits: hotelLimits(30, 5, 3),
    channelsLabel: "Up to 5 booking sites",
    features: [...hotelFeatures],
    onboarding: "Self-serve + setup call",
    support: "Priority email",
    highlights: [
      "Up to 30 rooms",
      "Up to 5 booking sites: choose from Booking.com, Airbnb, Expedia, Trip.com, Agoda, Hostelworld",
      "AI guest messaging: Booking.com ✓ Airbnb ✓ · Expedia, Trip.com (coming soon)",
      "Replies in every language",
      "3 staff logins",
      "Setup call · priority email support",
    ],
  },
  hotel_business: {
    id: "hotel_business",
    name: "Business",
    tagline: "Larger independent hotels",
    channel: "all",
    priceMonthly: 139,
    priceAnnual: 1390,
    currency: "USD",
    usd: 139,
    trialDays: 3,
    roomsLabel: "31–60 rooms",
    limits: hotelLimits(60, 6, -1),
    channelsLabel: "All 6 booking sites",
    features: [...hotelFeatures],
    onboarding: "Done-for-you setup",
    support: "Priority + WhatsApp/phone",
    highlights: [
      "Up to 60 rooms",
      "All 6 booking sites: Booking.com, Airbnb, Expedia, Trip.com, Agoda, Hostelworld",
      "AI guest messaging: Booking.com ✓ Airbnb ✓ · Expedia, Trip.com (coming soon)",
      "Replies in every language",
      "Unlimited staff logins",
      "Done-for-you setup · priority + WhatsApp/phone support",
    ],
  },

  // Legacy launch plan — no longer sold. Kept so test workspaces created
  // during the free launch still resolve (same allowance as Pro).
  hotel_free: {
    id: "hotel_free",
    name: "Launch (legacy)",
    tagline: "Free launch access",
    channel: "all",
    priceMonthly: 0,
    priceAnnual: 0,
    currency: "USD",
    usd: 0,
    trialDays: 0,
    limits: hotelLimits(30, 4, 3),
    features: [...hotelFeatures],
    highlights: [],
  },
};

// ─── Legacy plan key aliases (back-compat for older subscriptions) ──
// Old Instagram-era customers keep full access on the hotel product.
const LEGACY_ALIASES = {
  starter: "hotel_starter",
  growth: "hotel_pro",
  scale: "hotel_pro",
  business: "hotel_business",
  agency: "hotel_pro",
  ig_starter: "hotel_pro",
  ig_pro: "hotel_pro",
};

const resolvePlanId = (planId) => {
  if (!planId) return "free";
  if (PLANS[planId]) return planId;
  if (LEGACY_ALIASES[planId]) return LEGACY_ALIASES[planId];
  return "free";
};

const getPlan = (planId) => PLANS[resolvePlanId(planId)];

const planHasFeature = (planId, feature) => {
  const p = getPlan(planId);
  return !!p && p.features.includes(feature);
};

const SUPPORTED_CHANNELS = ["instagram", "whatsapp", "tiktok"];
const planSupportsChannel = (planId, channel) => {
  if (!SUPPORTED_CHANNELS.includes(channel)) return false;
  return planHasFeature(planId, `channel_${channel}`);
};

// Plans on sale, in display order.
const PUBLIC_PLAN_IDS = ["hotel_starter", "hotel_pro", "hotel_business"];

const PLAN_KEYS_FOR_ENUM = [
  "free",
  "hotel_starter",
  "hotel_pro",
  "hotel_business",
  "hotel_free",
  // legacy
  "ig_starter",
  "ig_pro",
  "starter",
  "growth",
  "scale",
  "business",
  "agency",
];

const PLAN_PRICES = Object.fromEntries(
  Object.values(PLANS).map((p) => [
    p.id,
    { monthly: p.priceMonthly, annual: p.priceAnnual },
  ]),
);

const PLAN_USD_PRICES = {
  free: { monthly: 0, annual: 0 },
  hotel_free: { monthly: 0, annual: 0 },
  hotel_starter: { monthly: 49, annual: 490 },
  hotel_pro: { monthly: 89, annual: 890 },
  hotel_business: { monthly: 139, annual: 1390 },
  extra_channel: { monthly: 10, annual: 100 },
  // legacy — kept so old webhook events still resolve an amount
  ig_starter: { monthly: 9, annual: 90 },
  ig_pro: { monthly: 19, annual: 190 },
};

// Commission the platform takes on bookings the BOT closes (social/direct).
// OTA-originated bookings (Booking.com/Airbnb) are always 0% — that's the deal.
// No per-booking charges (Dec 2026): Botlify earns only the plan fee. Kept as
// a constant (0) so the booking ledger code needs no changes.
const SOCIAL_BOOKING_COMMISSION_RATE = 0;
// Agents earn this share of each hotel payment for a set number of paid
// months. The numbers live in config/agentProgram.js.
const { agentProgram } = require("./agentProgram");
const CONSULTANT_REVENUE_SHARE_RATE = agentProgram.rate;
const CONSULTANT_SHARE_MONTHS = agentProgram.months;

/**
 * Effective room / OTA-channel / staff-login allowance for a workspace.
 * otaChannels = booking sites the plan includes (Starter 2, Pro 5, Business 6);
 * extraChannels = paid $10/month extra channels. Infinity = unlimited.
 */
function workspaceAllowance(workspace) {
  const plan = getPlan(workspace?.subscription?.plan);
  const l = plan.limits || {};
  const inf = (n) => (n === -1 || n === undefined || n === null ? Infinity : n);
  const extra = ADDONS.extra_channel.plans.includes(plan.id)
    ? Math.min(ADDONS.extra_channel.max, Number(workspace?.subscription?.addons?.extraChannels) || 0)
    : 0;
  const lifetime = !!workspace?.subscription?.lifetime;
  return {
    planId: plan.id,
    planName: plan.name,
    rooms: lifetime ? Infinity : inf(l.rooms),
    otaChannels: lifetime ? Infinity : Math.min(require("./otaCatalog").TOTAL, inf(l.otaChannels)),
    teamSeats: lifetime ? Infinity : inf(l.teamSeats),
    extraChannels: extra,
  };
}

module.exports = {
  PLANS,
  ADDONS,
  PUBLIC_PLAN_IDS,
  workspaceAllowance,
  FEATURES,
  LEGACY_ALIASES,
  PLAN_KEYS_FOR_ENUM,
  PLAN_PRICES,
  PLAN_USD_PRICES,
  SUPPORTED_CHANNELS,
  SOCIAL_BOOKING_COMMISSION_RATE,
  CONSULTANT_REVENUE_SHARE_RATE,
  CONSULTANT_SHARE_MONTHS,
  resolvePlanId,
  getPlan,
  planHasFeature,
  planSupportsChannel,
};
