const mongoose = require("mongoose");

const businessHoursSchema = new mongoose.Schema(
  {
    day: {
      type: String,
      // Accept both full names and the UI's short keys so existing data (and
      // any workspace.save() that re-validates it) never fails validation.
      enum: [
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
        "sunday",
        "mon",
        "tue",
        "wed",
        "thu",
        "fri",
        "sat",
        "sun",
      ],
    },
    isOpen: { type: Boolean, default: true },
    openTime: { type: String, default: "09:00" },
    closeTime: { type: String, default: "18:00" },
  },
  { _id: false },
);

const instagramConnectionSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["connected", "disconnected", "pending", "error"],
      default: "disconnected",
    },
    // Meta OAuth fields (encrypted at rest)
    igUserId: { type: String, select: false },
    // IG Business Account ID (returned by /me as `id`, used in webhook entry.id).
    // Different from igUserId/IGSID returned by token exchange.
    igBusinessAccountId: { type: String, select: false },
    accessToken: { type: String, select: false },
    pageId: { type: String, select: false },
    pageAccessToken: { type: String, select: false },
    // Public display fields
    username: String,
    displayName: String,
    profilePicture: String,
    followersCount: Number,
    // Last time we live-refreshed followers/profile from the provider (used to
    // throttle on-demand syncs from the dashboard).
    followersSyncedAt: Date,
    // Session-cookie fallback (encrypted)
    sessionCookie: { type: String, select: false },
    // Botlify Cloud (white-label hosted IG provider) — encrypted account id
    botlifyAccountId: { type: String, select: false },
    botlifyProfileId: { type: String, select: false },
    connectionType: {
      type: String,
      enum: ["meta_oauth", "session_cookie", "botlify_oauth"],
      default: "meta_oauth",
    },
    // Deterministic SHA-256 of the connected IG/Zernio account id. Unlike the
    // encrypted id fields (random output, can't be indexed for uniqueness),
    // this hash is stable, so a sparse UNIQUE index on it guarantees one IG
    // account can only be connected to ONE workspace at a time. Set on connect,
    // cleared on disconnect. See models index below.
    igAccountHash: { type: String, default: null },
    connectedAt: Date,
    tokenExpiresAt: Date,
    lastMessageAt: Date,
    webhookSubscribed: { type: Boolean, default: false },
    webhookError: { type: String, default: null },
    lastWebhookAt: { type: Date, default: null },
    lastWebhookType: { type: String, default: null },
  },
  { _id: false },
);

const workspaceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, unique: true, lowercase: true },
    industry: {
      type: String,
      enum: [
        // Active vertical keys (see config/verticalPacks.js — must stay in sync)
        "ecommerce",
        "restaurant",
        "beauty_salon",
        "dental_clinic",
        "medical",
        "fitness",
        "real_estate",
        "professional_services",
        "education",
        "automotive",
        "hospitality",
        "events",
        "general",
        // Legacy values kept so existing workspaces validate on re-save.
        "retail",
        "healthcare",
        "freelancer",
        "auto_hardware",
        "influencer",
        "other",
      ],
      required: true,
    },
    logo: String,
    businessHours: [businessHoursSchema],
    timezone: { type: String, default: "Asia/Karachi" },

    // Members
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    members: [
      {
        user: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        role: { type: String, enum: ["owner", "agent"], default: "agent" },
        // Granted areas for agents (owners implicitly have all).
        permissions: [{ type: String }],
        invitedAt: Date,
        joinedAt: Date,
      },
    ],

    // Outstanding team invites (email + hashed token) until accepted/revoked.
    pendingInvites: [
      {
        email: { type: String, lowercase: true, trim: true },
        role: { type: String, enum: ["owner", "agent"], default: "agent" },
        permissions: [{ type: String }],
        tokenHash: String,
        invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
        invitedAt: { type: Date, default: Date.now },
        expiresAt: Date,
      },
    ],

    // Instagram connection
    instagram: instagramConnectionSchema,

    // ── Additional messaging channels (hotel product) ───────────────────────
    // WhatsApp / Messenger / Telegram connections via the hosted provider, one
    // entry per platform. Instagram keeps its legacy subdoc above; new
    // channels live here. accountHash = SHA-256 of the provider account id so
    // a unique partial index can guarantee one account ↔ one workspace.
    channels: [
      {
        platform: {
          type: String,
          enum: ["whatsapp", "messenger", "telegram", "tiktok"],
          required: true,
        },
        status: {
          type: String,
          enum: ["connected", "disconnected", "pending", "error"],
          default: "disconnected",
        },
        // Which upstream provider carries this channel. WhatsApp rides Zernio;
        // TikTok needs a different one (Zernio has no TikTok messaging API), so
        // the transport is chosen per channel rather than assumed.
        provider: {
          type: String,
          enum: ["zernio", "qiscus", "respondio", "360dialog", "aisensy", "wasender"],
          default: "zernio",
        },
        // 360dialog: hash of the random token in this number's webhook URL —
        // routes inbound messages to the workspace and authenticates them.
        webhookTokenHash: { type: String, default: null, index: true },
        // AiSensy: the same token, encrypted, so the webhook URL can be shown again.
        webhookTokenEnc: { type: String, default: null },
        accountId: { type: String, select: false }, // encrypted provider id
        accountHash: { type: String, default: null },
        username: String,
        displayName: String,
        profilePicture: String,
        phoneNumber: String, // WhatsApp only
        connectedAt: Date,
        lastWebhookAt: Date,
        webhookError: { type: String, default: null },
      },
    ],

    // ── Consultant attribution (hotel product) ──────────────────────────────
    // Botlify Payments (Xendit xenPlatform). The hotel is a MANAGED
    // sub-account under Botlify's master account: guests pay into it through
    // Botlify's payment links and Botlify's fee is split off automatically.
    // accountStatus mirrors Xendit: INVITED → REGISTERED → AWAITING_DOCS → LIVE.
    payments: {
      provider: { type: String, default: null }, // "xendit"
      accountId: { type: String, default: null },
      accountStatus: { type: String, default: null },
      email: { type: String, default: null },
      // Ask guests to pay online when the AI books (false = pay at property).
      collectOnline: { type: Boolean, default: true },
      // Share of the room price taken online: 100 = full, 30 = 30% deposit.
      depositPercent: { type: Number, default: 100 },
      connectedAt: Date,
      liveAt: Date,
    },

    // Set once at onboarding when the hotel enters a consultant's referral
    // code. Drives the 20%-of-revenue share for CONSULTANT_SHARE_MONTHS.
    acquisition: {
      consultantId: { type: mongoose.Schema.Types.ObjectId, ref: "Consultant" },
      consultantCode: { type: String, default: null },
      attributedAt: Date,
    },

    // AI provider settings (runtime always uses Gemini; these are informational).
    // Legacy values (groq/openai) are kept in the enum so existing workspace
    // docs still validate on save — the runtime ignores this field regardless.
    aiSettings: {
      provider: {
        type: String,
        enum: ["gemini", "groq", "openai", "none"],
        default: "gemini",
      },
      model: { type: String, default: "gemini-2.5-flash" },
      systemPrompt: {
        type: String,
        default:
          "You are a friendly, professional assistant. Keep replies short, warm, and helpful.",
      },
      businessContext: { type: String, default: "" },

      // ── Persona (Phase 1) — the 3-field industry-standard setup ──────────
      // AI Role: who the bot is ("You are the assistant for Acme, a bakery…").
      aiRole: { type: String, default: "" },
      // Brand Voice: tone + formatting rules ("warm, concise, 1 emoji…").
      brandVoice: { type: String, default: "" },
      // Guardrails: explicit "never do" rules.
      guardrails: { type: String, default: "" },

      faqs: [
        {
          question: String,
          answer: String,
          // Topic tab in "Train your AI" (booking, arrival, food, …).
          category: { type: String, default: "general" },
          // The AI can't run a hotel without this one — drives the
          // "your AI is missing a few details" prompt until answered.
          required: { type: Boolean, default: false },
        },
      ],
      // Set once the defaults have been seeded, so a hotelier who deletes them
      // all isn't handed them back on their next visit.
      faqsSeeded: { type: Boolean, default: false },
      // Which version of the default knowledge this workspace has. Bumping it
      // merges NEW default questions in without touching the hotelier's edits.
      knowledgeVersion: { type: Number, default: 0 },

      // The people behind the hotel — who the AI points guests to.
      contacts: [
        {
          role: String, // front_desk, manager, emergency, taxi, …
          name: { type: String, default: "" },
          whatsapp: { type: String, default: "" },
          email: { type: String, default: "" },
          // "24/7", or a plain-language schedule ("Mon–Sat 8am–5pm").
          availability: { type: String, default: "" },
          // May the AI give this number to guests?
          shareWithGuests: { type: Boolean, default: false },
          notes: { type: String, default: "" },
        },
      ],

      // How the AI behaves in tricky situations — instructions, not replies.
      playbook: [
        {
          situation: String,
          response: String,
        },
      ],
      temperature: { type: Number, default: 0.4 },
      maxTokens: { type: Number, default: 240 },
      enabled: { type: Boolean, default: true },
      // Settings → WhatsApp → "WhatsApp AI replies". Off = guest WhatsApp
      // messages are still stored in the Inbox, but the AI (and every other
      // automated reply) stays silent so staff answer by hand.
      whatsappAiEnabled: { type: Boolean, default: true },
      // AI replies inside the Airbnb / Booking.com / Expedia guest inboxes.
      otaAiEnabled: { type: Boolean, default: true },
      handoffKeywords: {
        type: [String],
        default: ["human", "agent", "support"],
      },

      // What the bot should focus on (drives prompt behaviour).
      // support | sales | leads | bookings | traffic
      goals: { type: [String], default: ["support"] },
      // Reply in the same language the follower used.
      matchLanguage: { type: Boolean, default: true },
      // Politely collect name + email/phone when a lead shows interest.
      leadCapture: { type: Boolean, default: false },
      // End replies with a light question/CTA to keep the conversation going.
      engageBack: { type: Boolean, default: false },
      // Optional link the bot can share (booking page, shop, link-in-bio).
      ctaLink: { type: String, default: "" },

      // ── Product catalog (Phase 3) — structured items the bot can quote ───
      productCatalog: [
        {
          name: String,
          price: String,
          description: String,
          inStock: { type: Boolean, default: true },
        },
      ],

      // ── AI actions/tools (Phase 5) — what the agent may DO mid-chat ──────
      actions: {
        autoTag: { type: Boolean, default: true }, // let AI tag contacts
        captureLead: { type: Boolean, default: true }, // collect name + contact
      },
    },

    // Lightweight AI bot analytics (reset monthly) so creators see the value.
    aiStats: {
      repliesThisMonth: { type: Number, default: 0 },
      faqHits: { type: Number, default: 0 },
      handoffs: { type: Number, default: 0 },
      leadsCaptured: { type: Number, default: 0 },
      lastReplyAt: Date,
      monthlyResetAt: Date,
    },

    // Subscription
    subscription: {
      plan: {
        type: String,
        enum: [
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
        ],
        default: "free",
      },
      status: {
        type: String,
        enum: ["trialing", "active", "suspended", "cancelled", "past_due"],
        default: "trialing",
      },
      currentPeriodStart: Date,
      currentPeriodEnd: Date,
      trialEndsAt: Date,
      // Set once we've emailed the "trial ends soon" reminder, so we never
      // send it twice for the same trial.
      trialReminderSentAt: Date,
      activatedAt: Date,
      cancelAtPeriodEnd: { type: Boolean, default: false },
      billingCycleAnchor: Date,
      // Complimentary / lifetime-free account — always entitled, never charged,
      // never auto-disconnected. Set manually for comped users; no webhook
      // touches this flag, so it sticks across all provider events.
      lifetime: { type: Boolean, default: false },
      // Paid add-ons. Starter can buy up to 2 extra OTA channels ($10/mo each);
      // each is its own Creem subscription so it can be cancelled on its own.
      addons: {
        extraChannels: { type: Number, default: 0 },
        extraChannelSubs: [{ type: String }],
      },
      // Provider subscription/customer ids (for portal / cancel) + last provider.
      lemonSqueezySubscriptionId: String,
      paddleSubscriptionId: String,
      paddleCustomerId: String,
      creemSubscriptionId: String,
      creemCustomerId: String,
      provider: String,
      billingCycle: String,
    },

    // Usage tracking (resets monthly)
    usage: {
      messagesThisMonth: { type: Number, default: 0 },
      messagesLimit: { type: Number, default: 500 },
      lastResetDate: { type: Date, default: Date.now },
    },

    // Settings
    settings: {
      automationEnabled: { type: Boolean, default: true },
      minDelayMinutes: { type: Number, default: 3 },
      maxDelayMinutes: { type: Number, default: 15 },
      activeHourStart: { type: Number, default: 0 },
      activeHourEnd: { type: Number, default: 23 },
      quietSunday: { type: Boolean, default: false },
      botlifyBrandingEnabled: { type: Boolean, default: true },
      notifyOnNewFollower: { type: Boolean, default: true },
      usageAlerts: { type: Boolean, default: true },
      businessHoursEnabled: { type: Boolean, default: false },
      averageOrderValue: { type: Number, default: 25 },
    },

    // DM Automation messages
    dmMessages: {
      enabled: { type: Boolean, default: true },
      greeting: {
        type: String,
        default:
          "Hey {first_name}! 👋 Thanks so much for reaching out. How can we help you today?",
      },
      followUp1: {
        type: String,
        default:
          "Hey {name}, just checking in! 😊 Let me know if you have any questions.",
      },
      followUp2: {
        type: String,
        default:
          "Hi {name}! Wanted to make sure you saw my last message. Happy to help with anything!",
      },
      followUp3: {
        type: String,
        default:
          "Hey {name}, last message from me — just know I'm here whenever you're ready! 🙌",
      },
      followUpIntervalHours: { type: Number, default: 3 },
    },

    // Keyword triggers — when someone comments a keyword, auto-DM them
    // Each entry: { keyword: "DM", replyMessage: "Hey! Here's the info...", enabled: true }
    keywordTriggers: [
      {
        keyword: { type: String, required: true, trim: true },
        replyMessage: { type: String, required: true },
        enabled: { type: Boolean, default: true },
        matchType: {
          type: String,
          enum: ["contains", "exact", "starts_with", "ends_with"],
          default: "contains",
        },
        // Optional: attach Call-to-Action button to the DM
        ctaLabel: String,
        ctaUrl: String,
      },
    ],

    // DM keyword triggers — when user DMs a keyword, auto-reply
    dmKeywordTriggers: [
      {
        keyword: { type: String, required: true, trim: true },
        replyMessage: { type: String, required: true },
        enabled: { type: Boolean, default: true },
        matchType: {
          type: String,
          enum: ["contains", "exact", "starts_with", "ends_with"],
          default: "contains",
        },
        ctaLabel: String,
        ctaUrl: String,
      },
    ],

    // Story-reply trigger — when someone replies to your story
    storyReplyTrigger: {
      enabled: { type: Boolean, default: false },
      replyMessage: {
        type: String,
        default:
          "Thanks for replying to my story {name}! 💙 Got something cool for you — just DM 'INFO' to get details.",
      },
      // Optional per-keyword routing
      keywords: [
        {
          keyword: String,
          replyMessage: String,
          matchType: {
            type: String,
            enum: ["contains", "exact", "starts_with", "ends_with"],
            default: "contains",
          },
        },
      ],
    },

    // Story-mention trigger — when someone @mentions you in their story
    storyMentionTrigger: {
      enabled: { type: Boolean, default: false },
      replyMessage: {
        type: String,
        default:
          "Omg {name}, thanks so much for the mention! 🥹 Love it. DM me anytime!",
      },
    },

    // Share-to-story / share-to-DM — when someone shares your post or DMs you a share
    shareToStoryTrigger: {
      enabled: { type: Boolean, default: false },
      replyMessage: {
        type: String,
        default:
          "Thanks for sharing {name}! 💙 That means a lot. Here's something for you — DM 'MORE' to unlock.",
      },
    },

    // Live-comment trigger — keyword auto-reply on live-stream comments
    liveCommentTriggers: [
      {
        keyword: String,
        replyMessage: String,
        enabled: { type: Boolean, default: true },
      },
    ],

    // Ref-URL triggers — deep links (ig.me/m/username?ref=CODE) → custom welcome
    refUrlTriggers: [
      {
        code: { type: String, required: true, trim: true },
        label: String,
        replyMessage: { type: String, required: true },
        enabled: { type: Boolean, default: true },
      },
    ],

    // Ice-breakers / conversation starters
    conversationStarters: {
      enabled: { type: Boolean, default: false },
      greeting: {
        type: String,
        default: "👋 Hi! How can I help you today?",
      },
      options: [
        {
          label: String, // shown as quick-reply button
          payload: String, // internal id
          replyMessage: String,
        },
      ],
    },

    // Global fallback auto-reply — matches nothing else
    fallbackReply: {
      enabled: { type: Boolean, default: true },
      message: {
        type: String,
        default:
          "Hey {name}! 👋 Thanks for the message. A human will get back to you shortly.",
      },
      cooldownHours: { type: Number, default: 24 },
    },

    // Business-hours auto-reply (sent when outside hours)
    awayReply: {
      enabled: { type: Boolean, default: false },
      message: {
        type: String,
        default:
          "Thanks for reaching out {name}! 🌙 We're away right now but will get back to you within business hours.",
      },
    },

    // Holiday / manual-away mode. A single master switch the owner flips when
    // the team is on holiday, closed, or something's gone wrong. While ON it
    // takes priority over the AI bot and every other auto-reply: every new
    // message gets this one calm "we'll get back to you" reply. Turn OFF to
    // resume normal automation.
    holidayMode: {
      enabled: { type: Boolean, default: false },
      message: {
        type: String,
        default:
          "Hi {name}! 🙏 Thanks for your message. Our team is away right now, but a manager will personally get back to you within a day. We appreciate your patience!",
      },
      cooldownHours: { type: Number, default: 12 },
    },

    // AI Conversational Bot (Scale/Premium plan only)
    aiBot: {
      enabled: { type: Boolean, default: false },
      personality: {
        type: String,
        default:
          "You are a friendly, professional assistant for our Instagram business. Be concise, warm, and helpful. Keep replies under 2 sentences when possible. Use emojis sparingly.",
      },
      businessInfo: {
        type: String,
        default: "",
      },
      model: { type: String, default: "gemini-2.5-flash" },
      maxTurnsPerConversation: { type: Number, default: 20 },
      escalateOnKeywords: {
        type: [String],
        default: ["human", "agent", "support", "help"],
      },
    },

    // Hide negative comments — auto-moderation on post comments
    hideNegativeComments: {
      enabled: { type: Boolean, default: false },
      mode: {
        type: String,
        enum: ["profanity_only", "profanity_and_toxic", "all_flagged"],
        default: "profanity_and_toxic",
      },
      blockedWords: [{ type: String, lowercase: true, trim: true }],
      competitorNames: [{ type: String, lowercase: true, trim: true }],
      hiddenCount: { type: Number, default: 0 },
    },

    // VIP Comment Prioritizer (B4) — flag comments from watched usernames
    vipComments: {
      enabled: { type: Boolean, default: false },
      usernames: [{ type: String, lowercase: true, trim: true }],
      autoDmTemplate: {
        type: String,
        default: "",
      },
      flaggedCount: { type: Number, default: 0 },
    },

    // Sentiment tagging on inbound messages
    sentimentAnalysis: {
      enabled: { type: Boolean, default: false },
      autoFlagAngry: { type: Boolean, default: true },
    },

    // UI language preference — applies to agent dashboard
    language: {
      type: String,
      enum: ["en", "ur", "ar", "es", "fr", "hi"],
      default: "en",
    },

    // White-label branding (F11)
    branding: {
      customDomain: { type: String, default: null },
      brandName: { type: String, default: null },
      logoUrl: { type: String, default: null },
      primaryColor: { type: String, default: null },
      hideBotlify: { type: Boolean, default: false },
    },

    // Follower history snapshots (polled every 6h since IG has no follow webhook)
    followerHistory: [
      {
        count: Number,
        at: { type: Date, default: Date.now },
      },
    ],

    // Third-party integrations
    integrations: {
      shopify: {
        storeUrl: String,
        accessToken: { type: String, select: false },
        connectedAt: Date,
        productCount: { type: Number, default: 0 },
        scopes: {
          products: { type: Boolean, default: false },
          orders: { type: Boolean, default: false },
        },
        scopesCheckedAt: Date,
        authMethod: {
          type: String,
          enum: ["oauth", "manual", "storefront"],
          default: "manual",
        },
      },
      mailchimp: {
        apiKey: { type: String, select: false },
        listId: String,
        serverPrefix: String, // e.g. "us1"
        connectedAt: Date,
      },
    },

    // Referral program (G8)
    referral: {
      code: { type: String, unique: true, sparse: true, index: true },
      referredBy: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace" },
      signups: { type: Number, default: 0 },
      paidConversions: { type: Number, default: 0 },
      creditsEarned: { type: Number, default: 0 },
      creditsAvailable: { type: Number, default: 0 },
    },

    // Agency
    isAgencyManaged: { type: Boolean, default: false },
    agencyWorkspace: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace" },

    onboardingCompleted: { type: Boolean, default: false },
    onboardingStep: { type: Number, default: 0 },

    // Activation checklist — drives the "Get Started" card on dashboard
    activation: {
      welcomeSet: { type: Boolean, default: false },
      keywordsSet: { type: Boolean, default: false },
      contactsImported: { type: Boolean, default: false },
      testSent: { type: Boolean, default: false },
      dismissed: { type: Boolean, default: false },
    },

    // AI Knowledge Base — the bot's "training" material.
    //  - `content`  : free-form notes the creator types in.
    //  - `sources[]`: imported knowledge (website, products, etc.) each kept
    //                 separately so the creator can re-sync / remove one.
    aiKnowledge: {
      enabled: { type: Boolean, default: true },
      content: { type: String, default: "", maxlength: 12000 },
      sources: [
        {
          type: {
            type: String,
            enum: ["website", "text", "products", "shopify", "image"],
            default: "website",
          },
          label: { type: String, default: "" },
          url: { type: String, default: "" },
          imageUrl: { type: String, default: "" },
          content: { type: String, default: "", maxlength: 50000 },
          status: {
            type: String,
            enum: ["ready", "processing", "error"],
            default: "ready",
          },
          error: { type: String, default: "" },
          charCount: { type: Number, default: 0 },
          addedAt: { type: Date, default: Date.now },
          syncedAt: Date,
        },
      ],
      lastUpdatedAt: Date,
    },

    // Smart Orders — AI captures orders from chat, no payments
    smartOrders: {
      enabled: { type: Boolean, default: false },
      catalog: { type: String, default: "", maxlength: 5000 },
      paymentInstructions: { type: String, default: "", maxlength: 1000 },
      // Optional WhatsApp number to ping the merchant on new orders + daily digest
      notifyPhone: { type: String, default: "" },
      monthlyOrderCount: { type: Number, default: 0 },
      monthlyResetAt: Date,
      lastUpdatedAt: Date,
    },

    // ── Vertical / business-category config ─────────────────────────────────
    // Whether the user has picked & applied their business category. Drives the
    // onboarding gate (BusinessTypePage) and unlocks the tailored experience.
    verticalConfigured: { type: Boolean, default: false },
    // Which modules are ON for this vertical (seeded by verticalPacks, then
    // user-editable). Drives sidebar/dashboard visibility + bot capabilities.
    features: {
      appointments: { type: Boolean, default: false },
      catalog: { type: Boolean, default: false },
      orders: { type: Boolean, default: false },
      reservations: { type: Boolean, default: false },
      leadCapture: { type: Boolean, default: false },
      // Hotel product modules
      hotelBookings: { type: Boolean, default: true },
      transfers: { type: Boolean, default: true },
    },

    // ── Appointment Scheduling ──────────────────────────────────────────────
    // The bot offers real open slots, books them, and sends dual confirmations.
    appointments: {
      enabled: { type: Boolean, default: false },
      // Bookable services the customer can choose from.
      services: [
        {
          name: { type: String, default: "" },
          durationMinutes: { type: Number, default: 30 },
          price: { type: Number, default: 0 },
        },
      ],
      // Slot length + gap between appointments (minutes).
      slotMinutes: { type: Number, default: 30 },
      bufferMinutes: { type: Number, default: 10 },
      // How many appointments can occupy the same slot (1 = single provider).
      capacityPerSlot: { type: Number, default: 1 },
      // How far ahead customers can book (days).
      advanceDays: { type: Number, default: 30 },
      // Minimum lead time before a slot can be booked (hours).
      minNoticeHours: { type: Number, default: 2 },
      // If true, bookings are held as "pending" until the business approves.
      requireApproval: { type: Boolean, default: false },
      // Optional Google Maps location — shown in confirmations & profile.
      locationName: { type: String, default: "" },
      locationAddress: { type: String, default: "" },
      mapsUrl: { type: String, default: "" },
      // Where to notify the business of new bookings (defaults to owner email).
      notifyEmail: { type: String, default: "" },
      lastUpdatedAt: Date,
    },
  },
  {
    timestamps: true,
  },
);

// One Instagram account can only be connected to ONE workspace. The hash is a
// stable SHA-256 of the account id (the encrypted id fields can't be uniquely
// indexed). Sparse so the many workspaces with no connection (null) don't
// collide; partial so only real connections are constrained.
workspaceSchema.index(
  { "instagram.igAccountHash": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "instagram.igAccountHash": { $type: "string" },
    },
  },
);

// One WhatsApp/TikTok account ↔ one workspace (same guarantee as Instagram).
workspaceSchema.index(
  { "channels.accountHash": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "channels.accountHash": { $type: "string" },
    },
  },
);

// Generate slug from name
workspaceSchema.pre("save", async function (next) {
  if (this.isNew && !this.slug) {
    const base = this.name
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "-")
      .replace(/-+/g, "-")
      .slice(0, 30);
    const random = Math.random().toString(36).slice(2, 7);
    this.slug = `${base}-${random}`;
  }
  if (this.isNew && !this.referral?.code) {
    const code =
      "BOT" +
      Math.random()
        .toString(36)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "")
        .slice(0, 6);
    this.referral = { ...(this.referral || {}), code };
  }
  next();
});

/**
 * Is this workspace entitled to paid features? True only when it has a real
 * paid plan AND the subscription is trialing or active (and not a dead state).
 * A brand-new workspace (plan "free") is NOT entitled — it must start a trial.
 */
workspaceSchema.methods.isEntitled = function () {
  // Comped / lifetime-free accounts are always entitled, regardless of plan or
  // provider status. Checked first so no billing state can lock them out.
  if (this.subscription?.lifetime) return true;
  const { resolvePlanId } = require("../config/plans");
  const plan = resolvePlanId(this.subscription?.plan);
  if (plan === "free") return false;
  const status = this.subscription?.status || "trialing";
  // Only an active trial or a paid, in-good-standing subscription grants
  // access. past_due / cancelled / expired all LOCK the dashboard until the
  // owner pays again — Botlify has no free tier.
  return status === "trialing" || status === "active";
};

// Plan limits — sourced from src/config/plans.js (single source of truth)
workspaceSchema.methods.getPlanLimits = function () {
  const { getPlan } = require("../config/plans");
  const plan = getPlan(this.subscription?.plan);
  const l = plan.limits || {};
  const norm = (n) => (n === -1 || n === undefined ? Infinity : n);
  return {
    messages: norm(l.messages),
    contacts: norm(l.contacts),
    flows: norm(l.flows),
    numbers: norm(l.numbers ?? 0),
    teamSeats: norm(l.teamSeats ?? 1),
    rooms: norm(l.rooms),
    otaChannels: norm(l.otaChannels),
    aiRepliesPerDay: norm(l.aiRepliesPerDay ?? 0),
    planId: plan.id,
    channel: plan.channel,
  };
};

module.exports = mongoose.model("Workspace", workspaceSchema);
