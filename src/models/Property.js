const mongoose = require("mongoose");

/**
 * Property — one hotel/guesthouse/villa owned by a workspace.
 * Content is imported from Booking.com/Airbnb via Channex at onboarding, or
 * entered manually. Room inventory lives in RoomType.
 */
const propertySchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: "", maxlength: 8000 },
    propertyType: {
      type: String,
      enum: ["hotel", "guesthouse", "villa", "hostel", "apartment", "resort"],
      default: "hotel",
    },
    // Location
    address: { type: String, default: "" },
    city: { type: String, default: "" },
    state: { type: String, default: "" },
    country: { type: String, default: "" }, // ISO-2 preferred (e.g. "PT")
    zipCode: { type: String, default: "" },
    latitude: Number,
    longitude: Number,
    timezone: { type: String, default: "UTC" }, // set from the hotel's own location at onboarding
    // Presentation
    photos: [
      {
        url: String,
        caption: { type: String, default: "" },
        position: { type: Number, default: 0 },
      },
    ],
    amenities: [{ type: String }],
    starRating: { type: Number, min: 0, max: 5, default: 0 },
    // Money
    currency: { type: String, default: "USD" }, // rates currency (e.g. IDR/USD)
    // Policies
    checkInTime: { type: String, default: "14:00" },
    checkOutTime: { type: String, default: "11:00" },
    policies: { type: String, default: "", maxlength: 4000 },

    // ── Structured house rules ──────────────────────────────────────────────
    // Free-text `policies` above is for anything unusual. These are the rules
    // guests ask about by name, kept structured so the AI can answer them
    // directly instead of paraphrasing a paragraph.
    rules: {
      childrenWelcome: { type: Boolean, default: true },
      // Children at or above this age are charged as adults.
      childAgeLimit: { type: Number, default: 12 },
      cotsAvailable: { type: Boolean, default: false },
      cotPrice: { type: Number, default: 0 },
      petsAllowed: { type: Boolean, default: false },
      petFee: { type: Number, default: 0 },
      smokingAllowed: { type: Boolean, default: false },
      partiesAllowed: { type: Boolean, default: false },
      quietHours: { type: String, default: "" }, // "22:00 - 07:00"
      minAge: { type: Number, default: 0 }, // 0 = no minimum check-in age
    },

    // How guests can pay at the property — the AI tells them, and it shapes
    // what a direct booking confirmation should say.
    paymentMethods: {
      cash: { type: Boolean, default: true },
      card: { type: Boolean, default: false },
      bankTransfer: { type: Boolean, default: false },
      qris: { type: Boolean, default: false }, // Indonesia
      eWallet: { type: Boolean, default: false }, // GoPay/OVO/DANA
      payAtProperty: { type: Boolean, default: true },
      depositRequired: { type: Boolean, default: false },
      depositPercent: { type: Number, default: 0 },
    },
    // Contact shown to guests in confirmations
    phone: { type: String, default: "" },
    email: { type: String, default: "" },

    // ── OTA connectivity (channel-provider abstraction) ─────────────────────
    // provider "channex" and "beds24" = real-time API sync (a property uses one
    // or the other, never both); "ical" = free availability-only tier for
    // single-unit properties; "none" = direct/social only.
    // See services/channels/index.js for the router that maps this to a module.
    channel: {
      provider: {
        type: String,
        enum: ["none", "channex", "beds24", "zodomus", "wubook", "ical"],
        default: "none",
      },
      status: {
        type: String,
        enum: ["disconnected", "pending", "connected", "error"],
        default: "disconnected",
      },
      // Channex ids
      channexPropertyId: { type: String, default: null },
      channexGroupId: { type: String, default: null },
      // Beds24 id (their numeric property id, stored as a string for parity)
      beds24PropertyId: { type: String, default: null },
      // WuBook (WooDoo): the property's lcode inside our corporate account, and
      // the booking sites connected to it in the WooDoo panel. WuBook rooms are
      // the master inventory; each site's rooms are mapped to them in WooDoo.
      wubookLcode: { type: String, default: null, index: true },
      wubookPlanId: { type: Number, default: 0 }, // pricing plan we push to (0 = WuBook Parity)
      // Automatic site onboarding (see wubookService.startSiteConnection).
      wubookOnboarding: [
        {
          _id: false,
          ota: { type: String, required: true },
          name: { type: String, default: "" }, // display name (extra / custom sites)
          otaHotelId: { type: String, default: null },
          chid: { type: String, default: null },
          state: {
            type: String,
            enum: ["starting", "awaiting_approval", "mapping", "live", "needs_host_login", "awaiting_team", "error"],
            default: "starting",
          },
          message: { type: String, default: "" },
          error: { type: String, default: null },
          updatedAt: Date,
        },
      ],
      wubookChannels: [
        {
          _id: false,
          channelId: { type: String, required: true },
          ota: { type: String, default: "" },
          name: { type: String, default: "" },
        },
      ],
      // Zodomus is per channel: one link per OTA the hotel is listed on, each
      // with that OTA's own property id (Booking.com hotel id, Airbnb listing…).
      zodomus: [
        {
          _id: false,
          channelId: { type: Number, required: true },
          ota: { type: String, default: "" }, // booking_com | airbnb | expedia …
          otaPropertyId: { type: String, required: true },
          activatedAt: Date,
        },
      ],
      // Which OTAs are live on the Channex side (informational, from import).
      // Written from REAL connection state — never from user intent.
      connectedOtas: [{ type: String }], // e.g. ["booking_com", "airbnb"]
      // Which OTAs the hotel told us they're listed on, captured at onboarding
      // before any connection exists. Kept separate from connectedOtas so the
      // UI can never claim a channel is synced when it merely was requested.
      requestedOtas: [{ type: String }],
      lastSyncAt: Date,
      lastError: { type: String, default: null },

      // ── Connection lifecycle ──────────────────────────────────────────────
      // The honest, narratable state of the OTA connection. `status` above is
      // a coarse flag written by the import; this is the story the UI tells
      // the hotelier while the (unavoidable, 1–5 day) OTA approval runs in the
      // background. Written ONLY by services/hotel/connectionService.js from
      // what the provider actually reports — never from user intent.
      //
      //   not_started           → nothing imported yet
      //   importing             → import in flight
      //   imported              → content is ours; no OTA is live yet
      //   awaiting_ota_approval → provider has the mapping, OTA hasn't said yes
      //   live                  → at least one OTA is genuinely syncing
      //   error                 → provider reported a failure (see `message`)
      sync: {
        state: {
          type: String,
          enum: [
            "not_started",
            "importing",
            "imported",
            "awaiting_ota_approval",
            "live",
            "error",
          ],
          default: "not_started",
        },
        // Per-OTA truth, so the card can say "Booking.com pending, Airbnb live"
        // rather than collapsing both into one misleading badge.
        otaStatus: [
          {
            ota: { type: String, default: "" },
            status: {
              type: String,
              enum: ["pending", "live", "error"],
              default: "pending",
            },
            message: { type: String, default: "" },
            updatedAt: Date,
          },
        ],
        // May we hand rate/availability control to the OTAs yet? False until
        // every blocker below is cleared — this is the guard rail that stops
        // us pushing a zero rate onto a live Booking.com listing.
        readyToActivate: { type: Boolean, default: false },
        // Plain-language things the hotelier must fix, e.g.
        // "Set a nightly rate for Deluxe Double". Never codes.
        blockers: [{ type: String }],
        lastCheckedAt: Date,
        message: { type: String, default: "" },
      },

      // iCal tier
      icalImportUrls: [
        {
          source: { type: String, default: "" }, // "airbnb" | "booking_com" | other
          url: { type: String, default: "" },
          roomTypeId: { type: mongoose.Schema.Types.ObjectId, ref: "RoomType" },
          lastSyncAt: Date,
        },
      ],
    },

    // ── Airport transfers ───────────────────────────────────────────────────
    transfers: {
      // Does the hotel run its own pickup service? (asked at onboarding)
      hasOwnService: { type: Boolean, default: false },
      // If they do: flat price the bot quotes for their own service.
      ownServicePrice: { type: Number, default: 0 },
      ownServiceNotes: { type: String, default: "" },
      // If they don't: offer partner transfers (Mozio) on their behalf.
      offerPartnerService: { type: Boolean, default: true },
      airportCode: { type: String, default: "DPS" }, // nearest airport (IATA)
    },

    // Email relay for Expedia / Trip.com guest messages: the hotel's own
    // inbound address (set once in their extranets). See emailRelayService.
    emailRelay: {
      token: { type: String, default: null, index: true },
      address: { type: String, default: null },
    },

    // ── Hotel services ──────────────────────────────────────────────────────
    // What the property offers beyond the room (massage, spa, airport pickup,
    // tours, laundry, restaurant…). Asked at onboarding, edited in Settings →
    // Services, shown in the website's Services section and known by the AI.
    services: [
      {
        key: { type: String, default: "" }, // preset id (e.g. "massage") or "custom"
        name: { type: String, required: true, trim: true, maxlength: 80 },
        description: { type: String, default: "", maxlength: 400 },
        price: { type: Number, default: null }, // null = "ask us" / included
        priceUnit: { type: String, default: "" }, // "per person", "per hour", "per trip"…
        icon: { type: String, default: "" }, // lucide icon name hint for the UI
        image: { type: String, default: "" },
        enabled: { type: Boolean, default: true },
      },
    ],

    // ── Upsell catalog ──────────────────────────────────────────────────────
    // What the bot may offer on top of a stay. Seeded with sensible defaults at
    // onboarding; the hotel edits prices or switches items off.
    upsells: [
      {
        key: { type: String, required: true }, // early_checkin, upgrade, ...
        label: { type: String, required: true },
        price: { type: Number, default: 0 },
        enabled: { type: Boolean, default: true },
        description: { type: String, default: "" },
      },
    ],

    // ── Direct booking page ─────────────────────────────────────────────────
    // Public page at /book/<slug> — their rooms, their photos, 0% OTA fee.
    directBooking: {
      enabled: { type: Boolean, default: true },
      slug: { type: String, default: null },
    },

    // ── Revenue manager ─────────────────────────────────────────────────────
    revenue: {
      enabled: { type: Boolean, default: true },
      // Owner-approved guard rails the engine may never price outside of.
      minRate: { type: Number, default: 0 },
      maxRate: { type: Number, default: 0 },
      // "suggest" = owner taps approve (default). "auto" = engine pushes itself.
      mode: { type: String, enum: ["suggest", "auto"], default: "suggest" },
    },

    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

// Public direct-booking slug must be globally unique when set.
propertySchema.index(
  { "directBooking.slug": 1 },
  {
    unique: true,
    partialFilterExpression: { "directBooking.slug": { $type: "string" } },
  },
);

propertySchema.index(
  { "channel.channexPropertyId": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "channel.channexPropertyId": { $type: "string" },
    },
  },
);

// Same guarantee for Beds24: one remote property maps to exactly one of ours,
// so a second workspace can't quietly hijack a connected hotel.
propertySchema.index(
  { "channel.beds24PropertyId": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "channel.beds24PropertyId": { $type: "string" },
    },
  },
);

/**
 * Seed sensible defaults on creation so a brand-new property is immediately
 * useful: the extras the bot may sell, and a public booking slug. Done here
 * (not in a controller) so every creation path — manual, Channex import,
 * migration — gets the same result.
 */
propertySchema.pre("save", function (next) {
  if (this.isNew) {
    if (!this.upsells || !this.upsells.length) {
      this.upsells = [
        { key: "early_checkin", label: "Early check-in", price: 0, enabled: true },
        { key: "late_checkout", label: "Late check-out", price: 0, enabled: true },
        { key: "breakfast", label: "Breakfast", price: 0, enabled: true },
        { key: "airport_pickup", label: "Airport pickup", price: 0, enabled: true },
        { key: "room_upgrade", label: "Room upgrade", price: 0, enabled: true },
      ];
    }
    if (this.directBooking && !this.directBooking.slug && this.name) {
      const base = String(this.name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);
      const suffix = Math.random().toString(36).slice(2, 7);
      this.directBooking.slug = (base || "stay") + "-" + suffix;
    }
  }
  next();
});

module.exports = mongoose.model("Property", propertySchema);
