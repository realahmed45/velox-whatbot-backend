/**
 * readiness.js — one loud, honest report at boot about what is and isn't
 * configured.
 *
 * The failure mode this exists to prevent: a hotel is onboarded, everything
 * *looks* fine, and weeks later someone notices OTA bookings never arrived
 * because a key was missing or pointed at staging. Silent misconfiguration is
 * the expensive kind, so we say it plainly at startup.
 *
 * Never throws and never exits — a missing optional integration must not stop
 * the server. Only genuinely fatal gaps (no database, no auth secret) are
 * flagged as CRITICAL, and those already fail elsewhere.
 */
const logger = require("./logger");

const isSet = (v) => !!(v && String(v).trim() && !String(v).startsWith("your_"));

function checkReadiness() {
  const env = process.env;
  const prod = env.NODE_ENV === "production";
  const critical = [];
  const warnings = [];
  const ready = [];

  // ── Core (the app cannot work without these) ─────────────────────────────
  if (!isSet(env.MONGODB_URI)) critical.push("MONGODB_URI — no database");
  else ready.push("database");

  if (!isSet(env.JWT_SECRET)) critical.push("JWT_SECRET — logins will fail");
  if (!isSet(env.AES_SECRET_KEY)) {
    critical.push("AES_SECRET_KEY — channel tokens cannot be encrypted");
  }

  // ── AI (the product's core value) ────────────────────────────────────────
  if (!isSet(env.GEMINI_API_KEY)) {
    critical.push("GEMINI_API_KEY — the AI concierge and agent will not reply");
  } else ready.push("AI (Gemini)");

  // ── Booking sites (Beds24 is the channel manager) ────────────────────────
  if (!isSet(env.BEDS24_REFRESH_TOKEN) && !isSet(env.BEDS24_INVITE_CODE)) {
    critical.push(
      "BEDS24_REFRESH_TOKEN — booking-site sync is OFF: no bookings, no guest messages, no AI replies",
    );
  } else if (!isSet(env.BEDS24_REFRESH_TOKEN)) {
    warnings.push(
      "BEDS24_INVITE_CODE is set but BEDS24_REFRESH_TOKEN is not — the code is " +
        "single-use and expires in 24h; copy the refresh token from the log and save it",
    );
  } else {
    ready.push("booking sites (Beds24)");
    if (!isSet(env.BEDS24_WEBHOOK_TOKEN)) {
      warnings.push(
        "BEDS24_WEBHOOK_TOKEN missing — Beds24 webhooks will be REJECTED " +
          "(bookings still arrive by the 2-minute check, just slower)",
      );
    }
  }

  // ── Billing (Creem — live unless the key is a test key) ──────────────────
  const creem = require("../config/creem");
  if (!isSet(env.CREEM_API_KEY)) {
    critical.push("CREEM_API_KEY — hotels cannot pay for a plan");
  } else {
    const status = creem.setupStatus();
    if (creem.isSandbox()) {
      warnings.push("Creem is in TEST mode (test key or CREEM_ENV=test) — no real money is taken");
    }
    if (!isSet(env.CREEM_WEBHOOK_SECRET)) {
      critical.push("CREEM_WEBHOOK_SECRET missing — payments will not activate subscriptions");
    }
    if (status.missing.length) {
      critical.push("Creem products missing — these can't be bought: " + status.missing.join(", "));
    } else {
      ready.push(`billing (Creem ${creem.ENVIRONMENT === "production" ? "LIVE" : "test"})`);
    }
  }

  if (!isSet(env.ADMIN_NOTIFY_EMAIL)) {
    warnings.push(
      "ADMIN_NOTIFY_EMAIL — you won't be emailed about hotels to connect, new agents or agent questions",
    );
  }
  if (!isSet(env.REDIS_URL) && !isSet(env.REDIS_HOST)) {
    warnings.push("REDIS_URL — background queues run without Redis");
  }

  // ── Supporting services ──────────────────────────────────────────────────
  if (!isSet(env.BREVO_API_KEY)) {
    warnings.push("BREVO_API_KEY — no emails (confirmations, invoices, invites)");
  } else ready.push("email");

  if (!isSet(env.CLOUDINARY_CLOUD_NAME)) {
    warnings.push("CLOUDINARY_CLOUD_NAME — photo uploads will fail");
  } else ready.push("media uploads");

  if (prod && !isSet(env.SENTRY_DSN)) {
    warnings.push("SENTRY_DSN — production errors are only in local logs");
  }

  if (!isSet(env.API_PUBLIC_URL)) {
    critical.push(
      "API_PUBLIC_URL — webhook callback URLs will be wrong, channels and OTA sync will break",
    );
  }

  // ── Report ───────────────────────────────────────────────────────────────
  logger.info("[readiness] ready: " + (ready.join(", ") || "nothing"));
  warnings.forEach((w) => logger.warn("[readiness] " + w));
  critical.forEach((c) => logger.error("[readiness] CRITICAL: " + c));

  if (critical.length) {
    logger.error(
      "[readiness] " +
        critical.length +
        " critical issue(s) — the app is running but part of it will not work.",
    );
  } else if (!warnings.length) {
    logger.info("[readiness] everything is configured.");
  }

  return { critical, warnings, ready };
}

module.exports = { checkReadiness };
