const mongoose = require("mongoose");

/**
 * ListingProfile — everything a brand-new hotel needs to get listed on the
 * booking sites (Booking.com, Airbnb, Trip.com, Expedia) for the first time.
 *
 * Shared content (address, photos, amenities, house rules, rooms) stays on
 * Property / RoomType — Botlify is the master copy and the same data feeds the
 * website, the AI and, later, API listing creation. This model holds only what
 * exists *because* of the listing process: the business/legal identity the
 * OTAs verify, listing-only policies, the AI-written listing text, and the
 * per-site progress from "not started" to "connected".
 *
 * We deliberately do NOT store ID scans or bank details: the hotel enters
 * those straight into each OTA's own secure verification screens.
 */
const SITE_STATES = ["not_started", "account_created", "submitted", "live", "connected"];
// Agoda kept in the enum for old rows; the product offers the four below.
const OTAS = ["booking_com", "airbnb", "trip_com", "expedia", "agoda"];

const listingProfileSchema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    propertyId: { type: mongoose.Schema.Types.ObjectId, ref: "Property", required: true, unique: true },

    // Which sites the hotel wants to be on, and who does the clicking.
    targets: [{ type: String, enum: OTAS }],
    mode: { type: String, enum: ["self", "assisted"], default: "self" },

    // ── Business identity (what the OTAs verify) ─────────────────────────
    business: {
      entityType: { type: String, enum: ["individual", "company"], default: "company" },
      legalName: { type: String, default: "", maxlength: 200 },
      ownerName: { type: String, default: "", maxlength: 120 },
      contactEmail: { type: String, default: "", maxlength: 200 }, // becomes the OTA login — must be the hotel's
      contactPhone: { type: String, default: "", maxlength: 40 },
      licenseNumber: { type: String, default: "", maxlength: 60 }, // NIB in Indonesia
      taxId: { type: String, default: "", maxlength: 60 }, // NPWP in Indonesia
      registeredAddress: { type: String, default: "", maxlength: 400 },
      yearOpened: { type: Number, default: null },
      totalRooms: { type: Number, default: null },
    },

    // ── Listing-only policies ────────────────────────────────────────────
    policies: {
      cancellation: {
        type: String,
        enum: ["flexible", "moderate", "strict", "non_refundable"],
        default: "moderate",
      },
      prepayment: { type: String, enum: ["none", "deposit", "full"], default: "none" },
      minStayNights: { type: Number, default: 1 },
      checkInUntil: { type: String, default: "22:00" },
      taxesIncluded: { type: Boolean, default: true },
      instantBook: { type: Boolean, default: true }, // Airbnb
    },

    // ── Listing text (AI-drafted, hotel-edited) ──────────────────────────
    content: {
      headline: { type: String, default: "", maxlength: 120 }, // Booking.com one-liner
      description: { type: String, default: "", maxlength: 4000 }, // English
      descriptionLocal: { type: String, default: "", maxlength: 4000 }, // Bahasa Indonesia
      neighbourhood: { type: String, default: "", maxlength: 1500 },
      airbnbTitle: { type: String, default: "", maxlength: 50 }, // Airbnb hard limit
      houseRulesText: { type: String, default: "", maxlength: 1500 },
      generatedAt: Date,
    },

    // ── Per-site progress ────────────────────────────────────────────────
    sites: [
      {
        _id: false,
        ota: { type: String, enum: OTAS, required: true },
        status: { type: String, enum: SITE_STATES, default: "not_started" },
        otaHotelId: { type: String, default: "" }, // Booking.com hotel id / Airbnb listing id once known
        note: { type: String, default: "", maxlength: 500 },
        updatedAt: Date,
      },
    ],

    // ── Done-for-you request (Botlify team / consultant does the setup) ──
    assisted: {
      status: { type: String, enum: ["none", "requested", "in_progress", "done"], default: "none" },
      requestedAt: Date,
      preferredTime: { type: String, default: "", maxlength: 200 },
      adminNotes: { type: String, default: "", maxlength: 2000 },
      updatedAt: Date,
    },
  },
  { timestamps: true },
);

listingProfileSchema.statics.SITE_STATES = SITE_STATES;
listingProfileSchema.statics.OTAS = OTAS;

module.exports = mongoose.model("ListingProfile", listingProfileSchema);
