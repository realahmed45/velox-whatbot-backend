const mongoose = require("mongoose");

/**
 * Consultant — a door-to-door marketer who signs hotels up to Botlify.
 * Earns CONSULTANT_REVENUE_SHARE_RATE (20%) of everything Botlify earns from
 * each hotel they signed, for CONSULTANT_SHARE_MONTHS (12) after attribution.
 * Payouts are MANUAL (Dec 2026): the team pays by bank transfer and marks the
 * shares paid in /admin → Consultants (AUTO_PAYOUTS=true re-enables Xendit).
 * Agents sign up for free (POST /api/consultants/signup) and are approved
 * immediately: their unique code (BOT-XXXXX) works from day one. Admin can
 * still suspend an agent, which stops the code attributing new hotels.
 */
const consultantSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    // Referral code hotels enter at onboarding, e.g. "CON-4X9TQ2"
    code: { type: String, unique: true, uppercase: true, trim: true },
    status: {
      type: String,
      enum: ["pending", "approved", "suspended"],
      default: "pending",
      index: true,
    },
    // Public profile
    fullName: { type: String, default: "" },
    phone: { type: String, default: "" },
    country: { type: String, default: "ID" }, // ISO-2 (e.g. "ID") or country name
    city: { type: String, default: "" },
    companyName: { type: String, default: "" }, // agency / company, optional
    languages: [{ type: String }],
    expectedHotels: { type: Number, default: 0 }, // hotels they can reach / plan to sign
    heardFrom: { type: String, default: "" }, // how they heard about Botlify
    // Payout details. Automatic payouts use channelCode (Xendit: ID_BCA,
    // ID_MANDIRI, ID_GOPAY, ID_OVO, ID_DANA…) + accountNumber + accountName.
    payout: {
      channelCode: { type: String, default: "" },
      currency: { type: String, default: "IDR" },
      bankName: { type: String, default: "" },
      accountName: { type: String, default: "" },
      accountNumber: { type: String, default: "" },
      iban: { type: String, default: "" },
      notes: { type: String, default: "" },
    },
    // Denormalized totals (kept in sync by commissionService)
    totals: {
      hotelsSigned: { type: Number, default: 0 },
      accrued: { type: Number, default: 0 }, // lifetime accrued (USD)
      paid: { type: Number, default: 0 }, // lifetime paid out (USD)
    },
    approvedAt: Date,
    approvedBy: { type: String, default: "" }, // admin email
    suspendedReason: { type: String, default: "" },
  },
  { timestamps: true },
);

// Readable, unambiguous code: no 0/O/1/I/L.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function randomCode() {
  let c = "BOT-";
  for (let i = 0; i < 5; i++) c += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  return c;
}

consultantSchema.pre("save", async function (next) {
  if (this.isNew && !this.code) {
    // Retry on the (tiny) chance of a collision; the unique index is the backstop.
    for (let i = 0; i < 8; i++) {
      const c = randomCode();
      // eslint-disable-next-line no-await-in-loop
      if (!(await this.constructor.exists({ code: c }))) {
        this.code = c;
        break;
      }
    }
    if (!this.code) this.code = randomCode() + Date.now().toString(36).slice(-2).toUpperCase();
  }
  next();
});

module.exports = mongoose.model("Consultant", consultantSchema);
