const mongoose = require("mongoose");

/**
 * Consultant ("agent" in the UI) — someone, anywhere in the world, who
 * brings hotels to Botlify. Earns agentProgram.rate of each hotel payment for
 * agentProgram.months paid months (config/agentProgram.js).
 * Review first: signup creates a "pending" agent; an admin approves it in
 * /admin → Agents, which emails the agent their code (BOT-XXXXX). Only
 * approved codes link hotels. Payouts are manual, monthly, via Wise or bank
 * transfer, once the balance reaches agentProgram.payoutMinimum.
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
    country: { type: String, default: "" }, // ISO-2 (e.g. "GB") or country name
    city: { type: String, default: "" },
    companyName: { type: String, default: "" }, // agency / company, optional
    languages: [{ type: String }],
    expectedHotels: { type: Number, default: 0 }, // hotels they can reach / plan to sign
    heardFrom: { type: String, default: "" }, // how they heard about Botlify
    // Payout details. Automatic payouts use channelCode (Xendit: ID_BCA,
    // ID_MANDIRI, ID_GOPAY, ID_OVO, ID_DANA…) + accountNumber + accountName.
    payout: {
      method: { type: String, enum: ["", "wise", "bank"], default: "" },
      wiseEmail: { type: String, default: "" },
      channelCode: { type: String, default: "" },
      currency: { type: String, default: "USD" },
      bankName: { type: String, default: "" },
      accountName: { type: String, default: "" },
      accountNumber: { type: String, default: "" },
      iban: { type: String, default: "" },
      swift: { type: String, default: "" },
      notes: { type: String, default: "" },
    },
    // Denormalized totals (kept in sync by commissionService)
    totals: {
      hotelsSigned: { type: Number, default: 0 },
      accrued: { type: Number, default: 0 }, // lifetime accrued (USD)
      paid: { type: Number, default: 0 }, // lifetime paid out (USD)
    },
    // Agent Terms (/agents/terms) accepted at signup.
    termsAcceptedAt: Date,
    termsVersion: { type: String, default: "" },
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
