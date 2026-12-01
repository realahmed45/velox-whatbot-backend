/**
 * Product feature flags (Dec 2026 focus: OTA channel manager + AI messaging +
 * Creem billing). Everything else is HIDDEN, not deleted — flip the env var to
 * bring a feature back without touching code.
 *
 *   FEATURE_WHATSAPP=true        WhatsApp as a guest channel
 *   FEATURE_TRANSFERS=true       airport pickup / taxi service + driver dispatch
 *   FEATURE_WEBSITE=true         hotel websites
 *   FEATURE_GUEST_PAYMENTS=true  guests pay online (Xendit split payments)
 *   AUTO_PAYOUTS=true            automatic Xendit payouts to drivers/consultants
 *                                (off = consultants are paid manually from /admin)
 */
const on = (k) => String(process.env[k] || "").toLowerCase() === "true";

module.exports = {
  whatsapp: () => on("FEATURE_WHATSAPP"),
  transfers: () => on("FEATURE_TRANSFERS"),
  website: () => on("FEATURE_WEBSITE"),
  guestPayments: () => on("FEATURE_GUEST_PAYMENTS"),
  autoPayouts: () => on("AUTO_PAYOUTS"),
  /** Snapshot for the client (GET /api/billing/plans → features). */
  snapshot() {
    return {
      whatsapp: this.whatsapp(),
      transfers: this.transfers(),
      website: this.website(),
      guestPayments: this.guestPayments(),
    };
  },
};
