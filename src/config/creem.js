/**
 * Botlify — Creem configuration.
 *
 * Creem is our Merchant-of-Record: hosted checkout (redirect), collects payment
 * worldwide in USD (incl. the 3-day trial with card upfront), handles tax, and
 * pays out to our bank. Each Botlify plan + billing cycle maps to one Creem
 * "product" (the trial is configured on the product in the Creem dashboard).
 *
 * LIVE BY DEFAULT: real cards, real money, Creem's live API. The sandbox is
 * used only when the API key is a test key (starts with "creem_test_") or
 * CREEM_ENV=test is set. Live keys go with live product ids; never mix modes.
 *
 * Env (Render):
 *   CREEM_ENV                         optional: "production" | "test" (overrides the key check)
 *   CREEM_API_KEY                     Developers → API keys (LIVE key: creem_…)
 *   CREEM_WEBHOOK_SECRET              Developers → Webhooks → signing secret
 *   CREEM_PRODUCT_STARTER_MONTHLY     $49  / month
 *   CREEM_PRODUCT_STARTER_ANNUAL      $490 / year
 *   CREEM_PRODUCT_PRO_MONTHLY         $89  / month
 *   CREEM_PRODUCT_PRO_ANNUAL          $890 / year
 *   CREEM_PRODUCT_BUSINESS_MONTHLY    $139 / month
 *   CREEM_PRODUCT_BUSINESS_ANNUAL     $1,390 / year
 *   CREEM_PRODUCT_EXTRA_CHANNEL       $10  / month (extra booking site add-on, no trial)
 */

const API_KEY = process.env.CREEM_API_KEY || "";
const WEBHOOK_SECRET = process.env.CREEM_WEBHOOK_SECRET || "";
const ENVIRONMENT =
  process.env.CREEM_ENV === "production"
    ? "production"
    : process.env.CREEM_ENV === "test" || API_KEY.startsWith("creem_test_")
      ? "test"
      : "production";

const API_BASE =
  ENVIRONMENT === "test"
    ? "https://test-api.creem.io"
    : "https://api.creem.io";

const env = (k) => process.env[k] || "";

// plan id + billing cycle → Creem product id
const PRODUCTS = {
  hotel_starter: {
    monthly: env("CREEM_PRODUCT_STARTER_MONTHLY"),
    annual: env("CREEM_PRODUCT_STARTER_ANNUAL"),
  },
  hotel_pro: {
    // Falls back to the old single-plan product ids so nothing breaks mid-move.
    monthly: env("CREEM_PRODUCT_PRO_MONTHLY") || env("CREEM_PRODUCT_HOTEL_PRO_MONTHLY"),
    annual: env("CREEM_PRODUCT_PRO_ANNUAL") || env("CREEM_PRODUCT_HOTEL_PRO_ANNUAL"),
  },
  hotel_business: {
    monthly: env("CREEM_PRODUCT_BUSINESS_MONTHLY"),
    annual: env("CREEM_PRODUCT_BUSINESS_ANNUAL"),
  },
  // Legacy IG-era products — kept so old subscriptions' webhooks still map.
  ig_starter: {
    monthly: env("CREEM_PRODUCT_IG_STARTER_MONTHLY"),
    annual: env("CREEM_PRODUCT_IG_STARTER_ANNUAL"),
  },
  ig_pro: {
    monthly: env("CREEM_PRODUCT_IG_PRO_MONTHLY"),
    annual: env("CREEM_PRODUCT_IG_PRO_ANNUAL"),
  },
};

// Add-ons: id → Creem product id
const ADDON_PRODUCTS = {
  extra_channel: env("CREEM_PRODUCT_EXTRA_CHANNEL"),
};

// Reverse maps: product id → { plan, cycle } / add-on id, for webhooks.
const PRODUCT_TO_PLAN = {};
for (const [plan, cycles] of Object.entries(PRODUCTS)) {
  for (const [cycle, productId] of Object.entries(cycles)) {
    if (productId) PRODUCT_TO_PLAN[String(productId)] = { plan, cycle };
  }
}
const PRODUCT_TO_ADDON = {};
for (const [addon, productId] of Object.entries(ADDON_PRODUCTS)) {
  if (productId) PRODUCT_TO_ADDON[String(productId)] = addon;
}

const isConfigured = () => !!API_KEY;
const isSandbox = () => ENVIRONMENT === "test";

const getProductId = (plan, cycle) => PRODUCTS[plan]?.[cycle] || null;
const getAddonProductId = (addon) => ADDON_PRODUCTS[addon] || null;

const planForProduct = (productId) => PRODUCT_TO_PLAN[String(productId)] || null;
const addonForProduct = (productId) => PRODUCT_TO_ADDON[String(productId)] || null;

/** Which products are still missing — shown in /admin so setup gaps are obvious. */
function setupStatus() {
  const missing = [];
  if (!API_KEY) missing.push("CREEM_API_KEY");
  if (!WEBHOOK_SECRET) missing.push("CREEM_WEBHOOK_SECRET");
  const names = { hotel_starter: "STARTER", hotel_pro: "PRO", hotel_business: "BUSINESS" };
  for (const [plan, key] of Object.entries(names)) {
    if (!PRODUCTS[plan].monthly) missing.push(`CREEM_PRODUCT_${key}_MONTHLY`);
    if (!PRODUCTS[plan].annual) missing.push(`CREEM_PRODUCT_${key}_ANNUAL`);
  }
  if (!ADDON_PRODUCTS.extra_channel) missing.push("CREEM_PRODUCT_EXTRA_CHANNEL");
  return { environment: ENVIRONMENT, ready: missing.length === 0, missing };
}

module.exports = {
  API_KEY,
  WEBHOOK_SECRET,
  ENVIRONMENT,
  API_BASE,
  PRODUCTS,
  ADDON_PRODUCTS,
  isConfigured,
  isSandbox,
  getProductId,
  getAddonProductId,
  planForProduct,
  addonForProduct,
  setupStatus,
};
