const asyncHandler = require("express-async-handler");
const Workspace = require("../models/Workspace");
const Subscription = require("../models/Subscription");
const jazzcashService = require("../services/payments/jazzcashService");
const easypaisaService = require("../services/payments/easypaisaService");
const xenditService = require("../services/payments/xenditService");
const lemonSqueezyService = require("../services/payments/lemonSqueezyService");
const lsConfig = require("../config/lemonSqueezy");
const paddleService = require("../services/payments/paddleService");
const paddleConfig = require("../config/paddle");
const creemService = require("../services/payments/creemService");
const creemConfig = require("../config/creem");
const {
  sendInvoiceEmail,
  sendSubscriptionConfirmedEmail,
  sendSubscriptionCancelledEmail,
  sendPaymentFailedEmail,
} = require("../services/emailService");
const { v4: uuidv4 } = require("uuid");
const moment = require("moment");
const logger = require("../utils/logger");
const {
  PLANS,
  PLAN_PRICES,
  PLAN_USD_PRICES,
  PLAN_KEYS_FOR_ENUM,
  resolvePlanId,
  getPlan,
} = require("../config/plans");

const MESSAGE_LIMITS = Object.fromEntries(
  Object.values(PLANS).map((p) => [
    p.id,
    p.limits?.messages === -1 ? Infinity : p.limits?.messages || 0,
  ]),
);

const { PUBLIC_PLAN_IDS, ADDONS, workspaceAllowance } = require("../config/plans");
const features = require("../config/features");

/** Allowance as JSON (Infinity → -1 so it survives serialisation). */
const allowanceJson = (ws) => {
  const a = workspaceAllowance(ws);
  const j = (n) => (n === Infinity ? -1 : n);
  return { ...a, rooms: j(a.rooms), otaChannels: j(a.otaChannels), teamSeats: j(a.teamSeats) };
};

// @GET /api/billing/plans — Get available plans (channel-grouped)
const getPlans = asyncHandler(async (req, res) => {
  const plans = PUBLIC_PLAN_IDS.map((id) => {
    const p = PLANS[id];
    return {
      key: p.id,
      id: p.id,
      name: p.name,
      tagline: p.tagline,
      channel: p.channel,
      monthlyPrice: p.priceMonthly,
      annualPrice: p.priceAnnual,
      currency: p.currency,
      usd: p.usd,
      trialDays: p.trialDays || 0,
      limits: p.limits,
      highlights: p.highlights || [],
      features: p.features || [],
      recommended: !!p.recommended,
      premium: !!p.premium,
      roomsLabel: p.roomsLabel || "",
      onboarding: p.onboarding || "",
      support: p.support || "",
    };
  });
  res.json({
    success: true,
    plans,
    addons: Object.values(ADDONS),
    sandbox: creemConfig.isSandbox(),
    features: features.snapshot(),
  });
});

/** What the plan limits are measured against: rooms, booking channels, logins. */
async function planUsage(workspace) {
  try {
    const Property = require("../models/Property");
    const RoomType = require("../models/RoomType");
    const { channelUsage } = require("../services/planLimits");
    const property = await Property.findOne({ workspaceId: workspace._id }).sort({ createdAt: 1 }).lean();
    const rooms = property
      ? (await RoomType.find({ propertyId: property._id, active: { $ne: false } }).select("unitsCount").lean()).reduce(
          (n, r) => n + (Number(r.unitsCount) || 1),
          0,
        )
      : 0;
    const now = Date.now();
    const pending = (workspace.pendingInvites || []).filter((i) => !i.expiresAt || new Date(i.expiresAt).getTime() > now).length;
    return {
      rooms,
      // Core sites against the plan; extra channels (paid $10/mo) in use.
      otaChannels: property ? channelUsage(workspace, property).core : 0,
      extraChannels: property ? channelUsage(workspace, property).extraNeeded : 0,
      teamSeats: 1 + (workspace.members || []).length + pending,
    };
  } catch {
    return { rooms: 0, otaChannels: 0, extraChannels: 0, teamSeats: 1 };
  }
}

// @GET /api/billing/subscription — Get current subscription
const getSubscription = asyncHandler(async (req, res) => {
  const subscription = await Subscription.findOne({
    workspaceId: req.workspace._id,
  }).populate("latestInvoiceId");
  const workspace = req.workspace;

  // Surface the lifetime/comp flag (it lives on the Workspace, not the separate
  // Subscription doc) so the UI can show "Lifetime subscription" and hide the
  // renew/cancel controls.
  const lifetime = workspace.subscription?.lifetime === true;

  res.json({
    success: true,
    lifetime,
    subscription: subscription
      ? { ...subscription.toObject(), lifetime }
      : { lifetime, plan: workspace.subscription?.plan, status: "active" },
    usage: workspace.usage,
    planLimits: workspace.getPlanLimits(),
    allowance: allowanceJson(workspace),
    used: await planUsage(workspace),
    addons: workspace.subscription?.addons || { extraChannels: 0 },
    sandbox: creemConfig.isSandbox(),
  });
});

// @GET /api/billing/invoices — Get invoice history
const getInvoices = asyncHandler(async (req, res) => {
  const mongoose = require("mongoose");
  const Invoice = mongoose.model("Invoice");
  const invoices = await Invoice.find({ workspaceId: req.workspace._id })
    .sort({ createdAt: -1 })
    .limit(24);
  res.json({ success: true, invoices });
});

// @POST /api/billing/initiate — Start payment flow
const initiatePayment = asyncHandler(async (req, res) => {
  const {
    plan,
    billingCycle = "monthly",
    paymentMethod,
    mobileNumber,
  } = req.body;
  if (!plan || !paymentMethod) {
    res.status(400);
    throw new Error("Plan and payment method required");
  }
  const planId = resolvePlanId(plan);
  if (!PUBLIC_PLAN_IDS.includes(planId)) {
    res.status(400);
    throw new Error("Invalid plan");
  }
  if (planId === "free") {
    res.status(400);
    throw new Error("Free trial does not require payment");
  }

  const prices = PLAN_PRICES[planId];
  const amount = prices?.[billingCycle] ?? prices?.monthly;
  if (!amount) {
    res.status(400);
    throw new Error("Plan pricing unavailable");
  }
  const txnRef = `BL-${uuidv4().replace(/-/g, "").slice(0, 16).toUpperCase()}`;

  // ── Card subscription via Xendit (auto-recurring) ──────────────────────────
  if (paymentMethod === "card" || paymentMethod === "xendit") {
    if (!xenditService.isConfigured()) {
      res.status(503);
      throw new Error("Card payments are not configured yet");
    }
    const usd = PLAN_USD_PRICES[planId]?.[billingCycle];
    if (!usd) {
      res.status(400);
      throw new Error("USD pricing unavailable for this plan");
    }

    const clientUrl = process.env.CLIENT_URL || "https://botlify.site";
    const successUrl =
      process.env.XENDIT_SUCCESS_URL ||
      `${clientUrl}/dashboard/billing?billing=success`;
    const failureUrl =
      process.env.XENDIT_FAILURE_URL ||
      `${clientUrl}/dashboard/billing?billing=failed`;

    const checkout = await xenditService.createSubscriptionCheckout({
      referenceId: txnRef,
      amount: usd,
      currency: "USD",
      billingCycle,
      customer: {
        referenceId: String(req.workspace._id),
        email: req.user?.email,
        name: req.user?.name,
      },
      description: `Botlify ${planId} (${billingCycle})`,
      successUrl,
      failureUrl,
      metadata: {
        workspaceId: String(req.workspace._id),
        plan: planId,
        billingCycle,
      },
    });

    // Record a pending subscription so the webhook can resolve the workspace.
    await Subscription.findOneAndUpdate(
      { workspaceId: req.workspace._id },
      {
        plan: planId,
        billingCycle,
        status: "trialing",
        amount: usd,
        currency: "USD",
        provider: "xendit",
        paymentMethod: "card",
        xenditReferenceId: txnRef,
        xenditCustomerId: String(req.workspace._id),
        xenditSessionId: checkout.sessionId,
      },
      { upsert: true, new: true },
    );

    return res.json({
      success: true,
      redirectUrl: checkout.url,
      txnRef,
      amount: usd,
      currency: "USD",
      plan,
      billingCycle,
      message: "Redirecting to secure card checkout…",
    });
  }

  let result;
  if (paymentMethod === "jazzcash") {
    if (!mobileNumber) {
      res.status(400);
      throw new Error("Mobile number required for JazzCash");
    }
    result = await jazzcashService.initiatePayment({
      mobileNumber,
      amountPKR: amount,
      txnRefNo: txnRef,
      description: `Velox-Whatbot ${plan} plan`,
    });
  } else if (paymentMethod === "easypaisa") {
    if (!mobileNumber) {
      res.status(400);
      throw new Error("Mobile number required for EasyPaisa");
    }
    result = await easypaisaService.initiatePayment({
      mobileNumber,
      amountPKR: amount,
      orderRefNum: txnRef,
      description: `Velox-Whatbot ${plan} plan`,
    });
  } else {
    res.status(400);
    throw new Error("Unsupported payment method for now");
  }

  res.json({
    success: true,
    result,
    txnRef,
    amount,
    plan,
    billingCycle,
    message: result.success
      ? "Payment initiated. Check your mobile wallet app."
      : `Payment initiation failed: ${result.error || result.responseMessage}`,
  });
});

// @POST /api/billing/confirm — Confirm payment and activate plan
const confirmPayment = asyncHandler(async (req, res) => {
  const {
    txnRef,
    plan,
    billingCycle = "monthly",
    paymentMethod,
    responseCode,
  } = req.body;

  // Verify with payment provider
  let verified = false;
  if (paymentMethod === "jazzcash") {
    const check = await jazzcashService.verifyTransaction(txnRef);
    verified = check.success;
  } else if (paymentMethod === "easypaisa") {
    const check = await easypaisaService.checkStatus(txnRef);
    verified = check.success;
  }

  // For sandbox/test: accept 000 response code as success
  if (
    !verified &&
    (responseCode === "000" || responseCode === "0000") &&
    process.env.NODE_ENV !== "production"
  ) {
    verified = true;
  }

  if (!verified) {
    res.status(400);
    throw new Error("Payment verification failed");
  }

  await activatePlan({
    workspaceId: req.workspace._id,
    plan: resolvePlanId(plan),
    billingCycle,
    paymentMethod,
    txnRef,
    amount: PLAN_PRICES[resolvePlanId(plan)]?.[billingCycle],
  });

  res.json({ success: true, message: `${plan} plan activated successfully!` });
});

// Internal: Activate a plan after successful payment
const activatePlan = async ({
  workspaceId,
  plan,
  billingCycle,
  paymentMethod,
  txnRef,
  amount,
  currency = "PKR",
  provider,
  resetUsage = true,
  extra = {},
}) => {
  const now = new Date();
  const periodEnd =
    billingCycle === "annual"
      ? moment().add(1, "year").toDate()
      : moment().add(1, "month").toDate();
  const messagesLimit = MESSAGE_LIMITS[plan];
  const numericLimit = messagesLimit === Infinity ? -1 : messagesLimit || 0;

  const wsUpdate = {
    "subscription.plan": plan,
    "subscription.status": "active",
    "subscription.currentPeriodStart": now,
    "subscription.currentPeriodEnd": periodEnd,
    "usage.messagesLimit": numericLimit,
  };
  // On renewals we keep the running usage; only reset on a fresh activation.
  if (resetUsage) {
    wsUpdate["usage.messagesThisMonth"] = 0;
    wsUpdate["usage.lastResetDate"] = now;
  }
  await Workspace.findByIdAndUpdate(workspaceId, wsUpdate);

  // Activity log — a payment/activation happened.
  try {
    const { record, EVENTS } = require("../services/adminEvents");
    const wsDoc = await Workspace.findById(workspaceId)
      .select("name owner")
      .populate("owner", "name email");
    record(EVENTS.PAYMENT, {
      workspaceId,
      userId: wsDoc?.owner?._id,
      userEmail: wsDoc?.owner?.email,
      userName: wsDoc?.owner?.name,
      message: `${wsDoc?.owner?.name || wsDoc?.name || "A user"} is now paying (${plan}, ${billingCycle})`,
      meta: { plan, billingCycle },
    });
  } catch {
    /* best-effort */
  }

  await Subscription.findOneAndUpdate(
    { workspaceId },
    {
      plan,
      billingCycle,
      status: "active",
      amount,
      currency,
      ...(provider ? { provider } : {}),
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      paymentMethod,
      lastPaymentDate: now,
      lastPaymentAmount: amount,
      lastPaymentStatus: "paid",
      nextBillingDate: periodEnd,
      transactionId: txnRef,
      ...extra,
    },
    { upsert: true, new: true },
  );
};

// @POST /api/billing/webhook/xendit — Xendit recurring webhooks (public).
// Verified via the static x-callback-token header. Idempotent: Xendit may
// re-deliver, and activatePlan is safe to run more than once per cycle.
const handleXenditWebhook = asyncHandler(async (req, res) => {
  if (!xenditService.verifyWebhook(req)) {
    logger.warn("[Xendit webhook] invalid callback token — dropping");
    return res.sendStatus(401);
  }
  res.sendStatus(200); // ack fast

  const body = req.body || {};
  const event = (body.event || body.type || "").toLowerCase();
  const data = body.data || body;
  const meta = data.metadata || body.metadata || {};
  const referenceId =
    data.reference_id || data.plan_reference_id || body.reference_id;

  logger.info(`[Xendit webhook] event=${event} ref=${referenceId}`);

  // Resolve the workspace: prefer metadata, fall back to the pending sub row.
  let sub = null;
  if (meta.workspaceId) {
    sub = await Subscription.findOne({ workspaceId: meta.workspaceId });
  }
  if (!sub && referenceId) {
    sub = await Subscription.findOne({ xenditReferenceId: referenceId });
  }
  if (!sub) {
    logger.warn(`[Xendit webhook] no subscription matched (ref=${referenceId})`);
    return;
  }

  const plan = resolvePlanId(meta.plan || sub.plan);
  const billingCycle = meta.billingCycle || sub.billingCycle || "monthly";
  const planId =
    data.plan_id || data.recurring_plan_id || data.id || sub.xenditPlanId;

  if (
    event.includes("plan.activated") ||
    event.includes("plan_activated") ||
    event.includes("recurring_plan.activated")
  ) {
    await Subscription.updateOne(
      { _id: sub._id },
      { provider: "xendit", xenditPlanId: planId, status: "active" },
    );
    return;
  }

  if (event.includes("cycle.succeeded") || event.includes("payment.succeeded")) {
    // First charge OR a renewal — (re)activate and extend the period.
    await activatePlan({
      workspaceId: sub.workspaceId,
      plan,
      billingCycle,
      paymentMethod: "card",
      provider: "xendit",
      txnRef: data.action_id || data.id || sub.xenditReferenceId,
      amount: sub.amount,
      currency: sub.currency || "USD",
      resetUsage: true,
      extra: planId ? { xenditPlanId: planId } : {},
    });
    return;
  }

  if (event.includes("cycle.retrying")) {
    await Subscription.updateOne({ _id: sub._id }, { status: "past_due" });
    return;
  }

  if (
    event.includes("cycle.failed") ||
    event.includes("plan.inactivated") ||
    event.includes("payment.failed")
  ) {
    // All retries failed — suspend and drop the workspace back to free limits.
    await Subscription.updateOne(
      { _id: sub._id },
      { status: "suspended", lastPaymentStatus: "failed" },
    );
    await Workspace.findByIdAndUpdate(sub.workspaceId, {
      "subscription.status": "past_due",
    });
    return;
  }
});

// @POST /api/billing/cancel — Cancel subscription
const cancelSubscription = asyncHandler(async (req, res) => {
  // Lifetime/comped accounts have no billing to cancel — never let them
  // downgrade themselves.
  if (req.workspace.subscription?.lifetime === true) {
    return res.json({
      success: true,
      lifetime: true,
      message: "This is a lifetime account — nothing to cancel.",
    });
  }

  const sub = await Subscription.findOne({ workspaceId: req.workspace._id });

  // Stop future auto-charges on the gateway side for card subscriptions.
  if (sub?.provider === "xendit" && sub.xenditPlanId) {
    await xenditService.deactivatePlan(sub.xenditPlanId).catch(() => {});
  }
  if (sub?.provider === "lemonsqueezy" && sub.lemonSqueezySubscriptionId) {
    await lemonSqueezyService
      .cancelSubscription(sub.lemonSqueezySubscriptionId)
      .catch((e) => logger.warn("[LS] cancel API failed", { err: e.message }));
  }
  if (sub?.provider === "paddle" && sub.paddleSubscriptionId) {
    await paddleService
      .cancelSubscription(sub.paddleSubscriptionId)
      .catch((e) =>
        logger.warn("[Paddle] cancel API failed", { err: e.message }),
      );
  }
  if (sub?.provider === "creem" && sub.creemSubscriptionId) {
    await creemService
      .cancelSubscription(sub.creemSubscriptionId)
      .catch((e) =>
        logger.warn("[Creem] cancel API failed", { err: e.message }),
      );
  }

  await Subscription.findOneAndUpdate(
    { workspaceId: req.workspace._id },
    { cancelAtPeriodEnd: true, cancelledAt: new Date() },
  );
  await Workspace.findByIdAndUpdate(req.workspace._id, {
    "subscription.cancelAtPeriodEnd": true,
  });

  // Confirmation email — best-effort, never blocks the response.
  if (req.user?.email) {
    sendSubscriptionCancelledEmail({
      to: req.user.email,
      name: req.user.name,
      accessEndsDate: sub?.currentPeriodEnd || req.workspace.subscription?.currentPeriodEnd,
    }).catch((e) =>
      logger.warn("[cancel] email failed", { err: e.message }),
    );
  }

  res.json({
    success: true,
    message:
      "Subscription will be cancelled at the end of your billing period.",
  });
});

// ─── Lemon Squeezy (Merchant-of-Record, card subscriptions) ─────────────────

// @POST /api/billing/lemonsqueezy/checkout — owner starts a subscription.
// Body: { plan, billingCycle }. Returns a hosted checkout URL to redirect to.
const createLemonCheckout = asyncHandler(async (req, res) => {
  if (!lsConfig.isConfigured()) {
    res.status(503);
    throw new Error("Card payments are not configured yet.");
  }
  const { plan, billingCycle = "monthly" } = req.body;
  const planId = resolvePlanId(plan);
  if (!PUBLIC_PLAN_IDS.includes(planId)) {
    res.status(400);
    throw new Error("Invalid plan");
  }
  const cycle = billingCycle === "annual" ? "annual" : "monthly";
  const variantId = lsConfig.getVariantId(planId, cycle);
  if (!variantId) {
    res.status(503);
    throw new Error(
      "This plan isn't available for checkout yet. Please contact support.",
    );
  }

  const clientUrl = process.env.CLIENT_URL || "https://www.botlify.site";
  const url = await lemonSqueezyService.createCheckout({
    variantId,
    email: req.user.email,
    name: req.user.name,
    workspaceId: req.workspace._id,
    userId: req.user._id,
    plan: planId,
    cycle,
    redirectUrl: `${clientUrl}/dashboard/billing?checkout=success`,
  });

  res.json({ success: true, url });
});

// @GET /api/billing/lemonsqueezy/portal — owner opens the LS customer portal
// (update card, cancel, download invoices).
const getBillingPortal = asyncHandler(async (req, res) => {
  const sub = await Subscription.findOne({ workspaceId: req.workspace._id });
  if (!sub?.lemonSqueezySubscriptionId) {
    res.status(404);
    throw new Error("No active card subscription to manage.");
  }
  const url = await lemonSqueezyService.getCustomerPortalUrl(
    sub.lemonSqueezySubscriptionId,
  );
  if (!url) {
    res.status(502);
    throw new Error("Could not open the billing portal. Try again shortly.");
  }
  res.json({ success: true, url });
});

// @POST /api/billing/lemonsqueezy/webhook — LS posts subscription lifecycle
// events here. Public; verified via HMAC signature over the RAW body.
// req.body is a Buffer (express.raw is applied to this path in server.js).
const handleLemonSqueezyWebhook = asyncHandler(async (req, res) => {
  const raw = req.body; // Buffer
  const signature = req.headers["x-signature"];
  if (!lemonSqueezyService.verifyWebhookSignature(raw, signature)) {
    logger.warn("[LS webhook] invalid signature — dropping");
    return res.sendStatus(401);
  }
  res.sendStatus(200); // ack fast; process below

  let payload;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    logger.warn("[LS webhook] unparseable body");
    return;
  }

  const eventName = payload?.meta?.event_name;
  const custom = payload?.meta?.custom_data || {};
  const attrs = payload?.data?.attributes || {};
  const subId = payload?.data?.id;
  const workspaceId = custom.workspace_id;
  const variantId = attrs.variant_id || attrs.first_subscription_item?.variant_id;

  logger.info(`[LS webhook] event=${eventName} ws=${workspaceId} sub=${subId}`);

  if (!workspaceId) {
    logger.warn("[LS webhook] no workspace_id in custom_data — skipping");
    return;
  }

  // Figure out which plan/cycle this is (prefer explicit custom_data).
  const mapped = lsConfig.planForVariant(variantId) || {};
  const plan = resolvePlanId(custom.plan || mapped.plan || "");
  const variantName = (attrs.variant_name || "").toLowerCase();
  const cycle =
    custom.cycle ||
    mapped.cycle ||
    (variantName.includes("year") || variantName.includes("annual")
      ? "annual"
      : "monthly");

  try {
    switch (eventName) {
      case "subscription_created":
      case "subscription_updated":
      case "subscription_resumed":
      case "subscription_unpaused": {
        const status = attrs.status; // active | on_trial | paused | cancelled | expired | past_due | unpaid
        if (["active", "on_trial", "paused"].includes(status)) {
          await activatePlan({
            workspaceId,
            plan,
            billingCycle: cycle,
            paymentMethod: "card",
            provider: "lemonsqueezy",
            txnRef: subId,
            amount: PLAN_USD_PRICES[plan]?.[cycle] || 0,
            currency: "USD",
            resetUsage: eventName === "subscription_created",
            extra: {
              lemonSqueezySubscriptionId: subId,
              lemonSqueezyCustomerId: String(attrs.customer_id || ""),
              lemonSqueezyOrderId: String(attrs.order_id || ""),
              lemonSqueezyVariantId: String(variantId || ""),
              status: status === "on_trial" ? "trialing" : "active",
              trialEndsAt: attrs.trial_ends_at
                ? new Date(attrs.trial_ends_at)
                : undefined,
            },
          });
          // Mirror trial/renewal dates + LS id + status onto the workspace.
          await Workspace.findByIdAndUpdate(workspaceId, {
            "subscription.status":
              status === "on_trial" ? "trialing" : "active",
            "subscription.provider": "lemonsqueezy",
            "subscription.billingCycle": cycle,
            "subscription.lemonSqueezySubscriptionId": subId,
            "subscription.cancelAtPeriodEnd": !!attrs.cancelled,
            ...(attrs.trial_ends_at
              ? { "subscription.trialEndsAt": new Date(attrs.trial_ends_at) }
              : {}),
            ...(attrs.renews_at
              ? { "subscription.currentPeriodEnd": new Date(attrs.renews_at) }
              : {}),
          });
        } else if (["cancelled", "expired", "unpaid"].includes(status)) {
          await downgradeToTrial(workspaceId, subId);
        } else if (status === "past_due") {
          await Workspace.findByIdAndUpdate(workspaceId, {
            "subscription.status": "past_due",
          });
          await Subscription.findOneAndUpdate(
            { workspaceId },
            { status: "past_due" },
          );
        }
        break;
      }

      case "subscription_cancelled": {
        // Cancelled but usually still active until period end.
        await Subscription.findOneAndUpdate(
          { workspaceId },
          { cancelAtPeriodEnd: true, cancelledAt: new Date() },
        );
        await Workspace.findByIdAndUpdate(workspaceId, {
          "subscription.cancelAtPeriodEnd": true,
        });
        break;
      }

      case "subscription_expired": {
        await downgradeToTrial(workspaceId, subId);
        break;
      }

      case "subscription_payment_success": {
        await Subscription.findOneAndUpdate(
          { workspaceId },
          {
            lastPaymentDate: new Date(),
            lastPaymentStatus: "paid",
            status: "active",
          },
        );
        break;
      }

      case "subscription_payment_failed": {
        await Subscription.findOneAndUpdate(
          { workspaceId },
          { lastPaymentStatus: "failed", status: "past_due" },
        );
        await Workspace.findByIdAndUpdate(workspaceId, {
          "subscription.status": "past_due",
        });
        break;
      }

      default:
        logger.info(`[LS webhook] ignored event ${eventName}`);
    }
  } catch (err) {
    logger.error("[LS webhook] processing error", { err: err.message });
  }
});

// When a subscription truly ends, drop the workspace back to the (locked) trial
// state so paid features gate off.
async function downgradeToTrial(workspaceId, subId) {
  // Never downgrade a comped/lifetime account.
  const ws = await Workspace.findById(workspaceId).select("subscription.lifetime");
  if (ws?.subscription?.lifetime === true) {
    logger.info(`[billing] skip downgrade — workspace ${workspaceId} is lifetime`);
    return;
  }
  await Workspace.findByIdAndUpdate(workspaceId, {
    "subscription.plan": "free",
    "subscription.status": "cancelled",
    "subscription.cancelAtPeriodEnd": false,
  });
  // Match by workspaceId only — the old `lemonSqueezySubscriptionId: subId`
  // filter never matched Creem subs, so the Subscription doc drifted (stayed
  // "active" while the Workspace was "cancelled").
  await Subscription.findOneAndUpdate(
    { workspaceId },
    { status: "cancelled", cancelledAt: new Date() },
  );
  logger.info(`[billing] workspace ${workspaceId} downgraded (subscription ended)`);
}

// @POST /api/billing/select-plan — Directly activate a plan (no payment required).
// Used during testing / manual upgrades before card payment is live.
const selectPlan = asyncHandler(async (req, res) => {
  const { plan, billingCycle = "monthly" } = req.body;
  if (!plan) {
    res.status(400);
    throw new Error("Plan is required");
  }
  const planId = resolvePlanId(plan);
  if (!PUBLIC_PLAN_IDS.includes(planId)) {
    res.status(400);
    throw new Error("Invalid plan");
  }

  await activatePlan({
    workspaceId: req.workspace._id,
    plan: planId,
    billingCycle,
    paymentMethod: "manual",
    txnRef: `MANUAL-${Date.now()}`,
    amount: PLAN_PRICES[planId]?.[billingCycle] || 0,
  });

  res.json({
    success: true,
    message: `Plan changed to ${planId} successfully!`,
  });
});

// ─── Paddle (Merchant-of-Record, card subscriptions via Paddle.js) ──────────

// @POST /api/billing/paddle/checkout-info — owner picks a plan; we return the
// price id + client token + env so the frontend opens the Paddle.js overlay.
// Checkout runs client-side, so there's no server-side redirect URL.
const getPaddleCheckoutInfo = asyncHandler(async (req, res) => {
  if (!paddleConfig.isConfigured()) {
    res.status(503);
    throw new Error("Card payments are not configured yet.");
  }
  const { plan, billingCycle = "monthly" } = req.body;
  const planId = resolvePlanId(plan);
  if (!PUBLIC_PLAN_IDS.includes(planId)) {
    res.status(400);
    throw new Error("Invalid plan");
  }
  const cycle = billingCycle === "annual" ? "annual" : "monthly";
  const priceId = paddleConfig.getPriceId(planId, cycle);
  if (!priceId) {
    res.status(503);
    throw new Error(
      "This plan isn't available for checkout yet. Please contact support.",
    );
  }
  res.json({
    success: true,
    priceId,
    clientToken: paddleConfig.CLIENT_TOKEN,
    environment: paddleConfig.ENVIRONMENT,
    email: req.user.email,
    customData: {
      workspace_id: String(req.workspace._id),
      user_id: String(req.user._id),
      plan: planId,
      cycle,
    },
  });
});

// @GET /api/billing/paddle/portal — owner opens the Paddle customer portal.
const getPaddlePortal = asyncHandler(async (req, res) => {
  const sub = await Subscription.findOne({ workspaceId: req.workspace._id });
  if (!sub?.paddleCustomerId) {
    res.status(404);
    throw new Error("No active card subscription to manage.");
  }
  const url = await paddleService.createPortalSession(
    sub.paddleCustomerId,
    sub.paddleSubscriptionId,
  );
  if (!url) {
    res.status(502);
    throw new Error("Could not open the billing portal. Try again shortly.");
  }
  res.json({ success: true, url });
});

// @POST /api/billing/paddle/webhook — Paddle posts subscription lifecycle
// events here. Public; verified via Paddle-Signature over the RAW body.
const handlePaddleWebhook = asyncHandler(async (req, res) => {
  const raw = req.body; // Buffer (express.raw applied in server.js)
  const signature = req.headers["paddle-signature"];
  if (!paddleService.verifyWebhookSignature(raw, signature)) {
    logger.warn("[Paddle webhook] invalid signature — dropping");
    return res.sendStatus(401);
  }
  res.sendStatus(200); // ack fast

  let payload;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    logger.warn("[Paddle webhook] unparseable body");
    return;
  }

  const eventType = payload?.event_type;
  const data = payload?.data || {};
  const custom = data.custom_data || {};
  const workspaceId = custom.workspace_id;
  const subId = data.id; // subscription id on subscription.* events
  const customerId = data.customer_id;
  // price id lives on the first subscription item
  const item = (data.items && data.items[0]) || {};
  const priceId = item.price?.id || item.price_id;

  logger.info(
    `[Paddle webhook] event=${eventType} ws=${workspaceId} sub=${subId}`,
  );

  if (!workspaceId && !subId) return;

  const mapped = paddleConfig.planForPrice(priceId) || {};
  const plan = resolvePlanId(custom.plan || mapped.plan || "");
  const cycle = custom.cycle || mapped.cycle || "monthly";

  // Resolve workspace by custom_data first, else by stored paddle subscription.
  const findWs = async () => {
    if (workspaceId) return workspaceId;
    const s = await Subscription.findOne({ paddleSubscriptionId: subId });
    return s?.workspaceId;
  };

  try {
    switch (eventType) {
      case "subscription.created":
      case "subscription.updated":
      case "subscription.resumed": {
        const ws = await findWs();
        if (!ws) return;
        const status = data.status; // active | trialing | past_due | canceled | paused
        if (["active", "trialing", "paused"].includes(status)) {
          await activatePlan({
            workspaceId: ws,
            plan,
            billingCycle: cycle,
            paymentMethod: "card",
            provider: "paddle",
            txnRef: subId,
            amount: PLAN_USD_PRICES[plan]?.[cycle] || 0,
            currency: "USD",
            resetUsage: eventType === "subscription.created",
            extra: {
              paddleSubscriptionId: subId,
              paddleCustomerId: String(customerId || ""),
              paddlePriceId: String(priceId || ""),
              status: status === "trialing" ? "trialing" : "active",
              trialEndsAt: data.next_billed_at
                ? new Date(data.next_billed_at)
                : undefined,
            },
          });
          await Workspace.findByIdAndUpdate(ws, {
            "subscription.status":
              status === "trialing" ? "trialing" : "active",
            "subscription.provider": "paddle",
            "subscription.billingCycle": cycle,
            "subscription.paddleSubscriptionId": subId,
            "subscription.paddleCustomerId": String(customerId || ""),
            "subscription.cancelAtPeriodEnd":
              data.scheduled_change?.action === "cancel",
            ...(data.current_billing_period?.ends_at
              ? {
                  "subscription.currentPeriodEnd": new Date(
                    data.current_billing_period.ends_at,
                  ),
                }
              : {}),
            ...(status === "trialing" && data.next_billed_at
              ? {
                  "subscription.trialEndsAt": new Date(data.next_billed_at),
                }
              : {}),
          });
        } else if (status === "past_due") {
          await Workspace.findByIdAndUpdate(ws, {
            "subscription.status": "past_due",
          });
          await Subscription.findOneAndUpdate(
            { workspaceId: ws },
            { status: "past_due" },
          );
        } else if (["canceled"].includes(status)) {
          await downgradeToTrial(ws, subId);
        }
        break;
      }

      case "subscription.canceled": {
        const ws = await findWs();
        if (ws) await downgradeToTrial(ws, subId);
        break;
      }

      case "subscription.past_due":
      case "transaction.payment_failed": {
        const ws = await findWs();
        if (ws) {
          await Workspace.findByIdAndUpdate(ws, {
            "subscription.status": "past_due",
          });
          await Subscription.findOneAndUpdate(
            { workspaceId: ws },
            { status: "past_due", lastPaymentStatus: "failed" },
          );
        }
        break;
      }

      case "transaction.completed": {
        // A successful charge/renewal. Mark last payment; find ws by sub id.
        const sId = data.subscription_id;
        const s = sId
          ? await Subscription.findOne({ paddleSubscriptionId: sId })
          : null;
        const ws = s?.workspaceId || (await findWs());
        if (ws) {
          await Subscription.findOneAndUpdate(
            { workspaceId: ws },
            {
              lastPaymentDate: new Date(),
              lastPaymentStatus: "paid",
              status: "active",
            },
          );
        }
        break;
      }

      default:
        logger.info(`[Paddle webhook] ignored event ${eventType}`);
    }
  } catch (err) {
    logger.error("[Paddle webhook] processing error", { err: err.message });
  }
});

// ─── Creem (Merchant-of-Record, card subscriptions) — ACTIVE provider ───────

// @POST /api/billing/creem/checkout — owner starts a subscription. Returns a
// hosted checkout URL (redirect) with a 3-day trial + card upfront.
const createCreemCheckout = asyncHandler(async (req, res) => {
  const { plan, billingCycle = "monthly" } = req.body;
  const planId = resolvePlanId(plan);
  if (!PUBLIC_PLAN_IDS.includes(planId)) {
    res.status(400);
    throw new Error("Invalid plan");
  }
  // (Legacy) the free launch plan is no longer on sale — PUBLIC_PLAN_IDS above
  // already rejects it; this branch is kept only for old clients.
  if (planId === "hotel_free" && PUBLIC_PLAN_IDS.includes("hotel_free")) {
    await activatePlan({
      workspaceId: req.workspace._id,
      plan: "hotel_free",
      billingCycle: "monthly",
      paymentMethod: "none",
      provider: "internal",
      txnRef: `FREE-${Date.now()}`,
      amount: 0,
      currency: "USD",
    });
    const clientUrl = process.env.CLIENT_URL || "https://www.botlify.site";
    // Straight on to setting the hotel up, NOT to the dashboard. Picking a plan
    // is the first step of onboarding, not the last — sending them to /dashboard
    // here skipped the whole wizard and dropped them into an empty product. A
    // hotel that's already set up is switching plans, so it goes back to billing.
    const isSetUp = await require("../models/Property").exists({
      workspaceId: req.workspace._id,
      active: true,
    });
    return res.json({
      success: true,
      activated: true,
      url: isSetUp
        ? `${clientUrl}/dashboard/billing?checkout=success`
        : `${clientUrl}/onboarding/hotel`,
    });
  }
  const cycle = billingCycle === "annual" ? "annual" : "monthly";

  if (!creemConfig.isConfigured()) {
    res.status(503);
    throw new Error("Card payments are not configured yet.");
  }
  const productId = creemConfig.getProductId(planId, cycle);
  if (!productId) {
    res.status(503);
    throw new Error(
      "This plan isn't available for checkout yet. Please contact support.",
    );
  }

  const clientUrl = process.env.CLIENT_URL || "https://www.botlify.site";
  // A hotel that hasn't been set up yet comes back to the wizard, not to a
  // billing receipt — paying is step one of onboarding. One that already has a
  // property is upgrading, and belongs back on the billing screen.
  const alreadySetUp = await require("../models/Property").exists({
    workspaceId: req.workspace._id,
    active: true,
  });
  const url = await creemService.createCheckout({
    productId,
    email: req.user.email,
    successUrl: alreadySetUp
      ? `${clientUrl}/dashboard/billing?checkout=success`
      : `${clientUrl}/onboarding/hotel`,
    requestId: String(req.workspace._id),
    metadata: {
      workspace_id: String(req.workspace._id),
      user_id: String(req.user._id),
      plan: planId,
      cycle,
    },
  });
  res.json({ success: true, url });
});

// @POST /api/billing/creem/addon — buy one extra booking channel ($10/mo), any
// plan. Optional { ota, otaHotelId, otaName }: the site to connect once paid.
// Each add-on is its own Creem subscription (cancel one without touching the plan).
const createCreemAddonCheckout = asyncHandler(async (req, res) => {
  const addonId = req.body?.addon || "extra_channel";
  const addon = ADDONS[addonId];
  if (!addon) {
    res.status(400);
    throw new Error("Unknown add-on");
  }
  const ws = req.workspace;
  const planId = resolvePlanId(ws.subscription?.plan);
  if (!addon.plans.includes(planId) || !["active", "trialing"].includes(ws.subscription?.status)) {
    res.status(400);
    throw new Error("Start your plan first, then add channels.");
  }
  const have = Number(ws.subscription?.addons?.extraChannels) || 0;
  if (have >= addon.max) {
    res.status(400);
    throw new Error(`You have ${addon.max} extra channels already. Contact us and we'll set up more.`);
  }
  const site = req.body?.ota ? require("../config/otaCatalog").resolve(req.body.ota, req.body.otaName) : null;
  if (req.body?.ota && !site) {
    res.status(400);
    throw new Error("Pick a booking site from the list.");
  }
  if (!creemConfig.isConfigured()) {
    res.status(503);
    throw new Error("Card payments are not configured yet.");
  }
  const productId = creemConfig.getAddonProductId(addonId);
  if (!productId) {
    res.status(503);
    throw new Error("This add-on isn't available for checkout yet. Please contact support.");
  }
  const clientUrl = process.env.CLIENT_URL || "https://www.botlify.site";
  const url = await creemService.createCheckout({
    productId,
    email: req.user.email,
    successUrl: site
      ? `${clientUrl}/dashboard/channels?addon=success&site=${encodeURIComponent(site.name)}`
      : `${clientUrl}/dashboard/settings?tab=billing&addon=success`,
    metadata: {
      workspace_id: String(ws._id),
      user_id: String(req.user._id),
      addon: addonId,
      ...(site
        ? { ota: site.key, ota_name: site.name, ota_hotel_id: String(req.body?.otaHotelId || "").slice(0, 60) }
        : {}),
    },
  });
  res.json({ success: true, url });
});

/**
 * Apply an add-on webhook event. Recomputes the count from the set of live
 * add-on subscription ids, so duplicate / out-of-order events are harmless.
 */
/** One reference per subscription per billing period, so a payment reported
 * by two webhook events (checkout + paid) is recorded once. */
const paymentRef = (prefix, subId, cycle = "monthly", d = new Date()) =>
  `${prefix}:${subId}:${cycle === "annual" ? d.getUTCFullYear() : `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`}`;

async function applyAddonEvent({ workspaceId, subId, addonId, eventType, meta = {}, paidNow }) {
  if (addonId !== "extra_channel" || !subId) return;
  let wsId = workspaceId;
  if (!wsId) {
    const w = await Workspace.findOne({ "subscription.addons.extraChannelSubs": subId }).select("_id");
    wsId = w?._id;
  }
  if (!wsId) return;
  const ending = ["subscription.canceled", "subscription.expired"].includes(eventType);
  const starting = ["checkout.completed", "subscription.active", "subscription.paid", "subscription.trialing"].includes(eventType);
  if (!ending && !starting) return;
  const update = ending
    ? { $pull: { "subscription.addons.extraChannelSubs": subId } }
    : { $addToSet: { "subscription.addons.extraChannelSubs": subId } };
  const w = await Workspace.findByIdAndUpdate(wsId, update, { new: true });
  if (!w) return;
  const count = Math.min(ADDONS.extra_channel.max, (w.subscription?.addons?.extraChannelSubs || []).length);
  await Workspace.updateOne({ _id: wsId }, { $set: { "subscription.addons.extraChannels": count } });
  logger.info(`[Creem webhook] add-on ${addonId} ${ending ? "removed" : "added"} ws=${wsId} → ${count} extra channel(s)`);
  // Paid for a specific site → start connecting it now.
  if (starting && meta.ota) {
    try {
      const Property = require("../models/Property");
      const property = await Property.findOne({ workspaceId: wsId }).sort({ createdAt: 1 });
      const already = (property?.channel?.wubookOnboarding || []).some((o) => o.ota === meta.ota && o.state !== "error");
      if (property && !already) {
        const managed = require("../services/channels/managedSites");
        const site = managed.managedMode()
          ? await managed.queueSite(property, { ota: meta.ota, otaHotelId: meta.ota_hotel_id })
          : await require("../services/channels/wubookService").startSiteConnection(property, {
              ota: meta.ota,
              otaName: meta.ota_name,
              otaHotelId: meta.ota_hotel_id,
            });
        logger.info(`[Creem webhook] add-on site ${meta.ota} → ${site?.state} ws=${wsId}`);
        if (site?.state === "awaiting_team" && process.env.ADMIN_NOTIFY_EMAIL) {
          await require("../services/emailService")
            .sendEmail({
              to: process.env.ADMIN_NOTIFY_EMAIL,
              subject: `Connect ${site.name || meta.ota} (paid add-on)`,
              html: `<p>Workspace ${String(wsId)} paid for <b>${String(site.name || meta.ota).replace(/[<>&]/g, "")}</b>. Their ID on that site: ${String(meta.ota_hotel_id || "not given").replace(/[<>&]/g, "")}.</p><p>Connect it in the channel manager (Beds24), then mark it live in Admin → Channels.</p>`,
            })
            .catch(() => {});
        }
      }
    } catch (e) {
      logger.warn("[Creem webhook] add-on site connect failed", { err: e.message, ota: meta.ota });
    }
  }
  // Revenue (and the agent's share) only when money was actually taken.
  const paid = paidNow ?? eventType === "subscription.paid";
  if (starting && paid) {
    try {
      const { recordRevenue } = require("../services/commissionService");
      await recordRevenue({
        workspaceId: wsId,
        type: "saas",
        amount: PLAN_USD_PRICES.extra_channel.monthly,
        currency: "USD",
        reference: paymentRef("creem-addon", subId),
        collected: true,
        months: 0, // add-ons don't use up the agent's paid months
      });
    } catch (e) {
      logger.warn("[Creem webhook] add-on ledger failed", { err: e.message });
    }
  }
}

// @GET /api/billing/creem/portal — owner opens the Creem customer portal.
const getCreemPortal = asyncHandler(async (req, res) => {
  const sub = await Subscription.findOne({ workspaceId: req.workspace._id });
  if (!sub?.creemCustomerId) {
    res.status(404);
    throw new Error("No active card subscription to manage.");
  }
  const url = await creemService.getPortalLink(sub.creemCustomerId);
  if (!url) {
    res.status(502);
    throw new Error("Could not open the billing portal. Try again shortly.");
  }
  res.json({ success: true, url });
});

// @POST /api/billing/creem/webhook — Creem posts subscription lifecycle events.
// Public; verified via `creem-signature` HMAC over the RAW body.
const handleCreemWebhook = asyncHandler(async (req, res) => {
  const raw = req.body; // Buffer (express.raw applied in server.js)
  const signature = req.headers["creem-signature"];
  if (!creemService.verifyWebhookSignature(raw, signature)) {
    logger.warn("[Creem webhook] invalid signature — dropping");
    return res.sendStatus(401);
  }
  res.sendStatus(200); // ack fast

  let payload;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    logger.warn("[Creem webhook] unparseable body");
    return;
  }

  const eventType = payload?.eventType || payload?.event_type;
  const obj = payload?.object || payload?.data || {};
  // Metadata may sit on the object or on a nested order/subscription.
  const meta = obj.metadata || obj.order?.metadata || {};
  const workspaceId = meta.workspace_id;

  // Subscription + customer + product ids across the various event shapes.
  const subObj = obj.subscription || (obj.object === "subscription" ? obj : obj);
  const subId =
    (typeof subObj === "object" ? subObj.id : subObj) || obj.subscription_id;
  const customer = obj.customer || subObj?.customer;
  const customerId =
    typeof customer === "object" ? customer.id : customer || obj.customer_id;
  const product = obj.product || subObj?.product;
  const productId =
    (typeof product === "object" ? product.id : product) || obj.product_id;
  const status = (typeof subObj === "object" && subObj.status) || obj.status;

  logger.info(
    `[Creem webhook] event=${eventType} ws=${workspaceId} sub=${subId} status=${status}`,
  );
  // Was money taken by this event? A trial checkout charges 0.
  const orderAmount = Number(obj.order?.amount ?? obj.last_transaction?.amount ?? obj.amount ?? 0);
  const paidNow =
    eventType === "subscription.paid" || (eventType === "checkout.completed" && orderAmount > 0);

  // Add-on subscriptions (extra channel) never touch the main plan.
  const addonId = meta.addon || creemConfig.addonForProduct(productId);
  if (addonId) {
    try {
      await applyAddonEvent({ workspaceId, subId, addonId, eventType, meta, paidNow });
    } catch (err) {
      logger.error("[Creem webhook] add-on processing error", { err: err.message });
    }
    return;
  }
  // A cancel/expiry for an add-on whose metadata wasn't echoed back: if this
  // sub id is a known add-on, handle it as one.
  if (subId && (await Workspace.exists({ "subscription.addons.extraChannelSubs": subId }))) {
    await applyAddonEvent({ subId, addonId: "extra_channel", eventType }).catch(() => {});
    return;
  }

  const mapped = creemConfig.planForProduct(productId) || {};
  const plan = resolvePlanId(meta.plan || mapped.plan || "");
  const cycle = meta.cycle || mapped.cycle || "monthly";

  const findWs = async () => {
    if (workspaceId) return workspaceId;
    const s = await Subscription.findOne({ creemSubscriptionId: subId });
    return s?.workspaceId;
  };

  const activate = async (ws, statusLabel, fresh) => {
    await activatePlan({
      workspaceId: ws,
      plan,
      billingCycle: cycle,
      paymentMethod: "card",
      provider: "creem",
      txnRef: subId || obj.id,
      amount: PLAN_USD_PRICES[plan]?.[cycle] || 0,
      currency: "USD",
      resetUsage: fresh,
      extra: {
        creemSubscriptionId: subId,
        creemCustomerId: String(customerId || ""),
        creemProductId: String(productId || ""),
        status: statusLabel,
      },
    });
    await Workspace.findByIdAndUpdate(ws, {
      "subscription.status": statusLabel,
      "subscription.provider": "creem",
      "subscription.billingCycle": cycle,
      "subscription.creemSubscriptionId": subId,
      "subscription.creemCustomerId": String(customerId || ""),
    });
    // Commission ledger: SaaS revenue (drives the agent's share), only when
    // this event took money: never for a trial or a status update.
    if (statusLabel === "active" && paidNow) {
      try {
        const { recordRevenue } = require("../services/commissionService");
        await recordRevenue({
          workspaceId: ws,
          type: "saas",
          amount: PLAN_USD_PRICES[plan]?.[cycle] || 0,
          currency: "USD",
          reference: paymentRef("creem", subId || obj.id || "", cycle),
          collected: true, // Creem has charged the card
          months: cycle === "annual" ? 12 : 1,
        });
      } catch (e) {
        logger.warn("[Creem webhook] ledger record failed", { err: e.message });
      }
    }
  };

  // Email the workspace owner (best-effort). Looks up the owner from the ws.
  const emailOwner = async (ws, fn) => {
    try {
      const w = await Workspace.findById(ws).populate("owner", "name email");
      const owner = w?.owner;
      if (owner?.email) await fn(owner);
    } catch (e) {
      logger.warn("[Creem webhook] owner email failed", { err: e.message });
    }
  };

  try {
    switch (eventType) {
      case "checkout.completed":
      case "subscription.paid":
      case "subscription.active": {
        const ws = await findWs();
        if (ws) {
          await activate(ws, "active", eventType === "checkout.completed");
          // Confirmation email only on the initial checkout (not every renewal).
          if (eventType === "checkout.completed") {
            await emailOwner(ws, (owner) =>
              sendSubscriptionConfirmedEmail({
                to: owner.email,
                name: owner.name,
                planName: `Botlify ${getPlan(plan)?.name || "Pro"}`,
                cycle,
              }),
            );
          }
        }
        break;
      }
      case "subscription.trialing": {
        const ws = await findWs();
        if (ws) {
          await activate(ws, "trialing", true);
          if (obj.next_transaction_date || subObj?.next_transaction_date) {
            await Workspace.findByIdAndUpdate(ws, {
              "subscription.trialEndsAt": new Date(
                obj.next_transaction_date || subObj.next_transaction_date,
              ),
            });
          }
        }
        break;
      }
      case "subscription.update": {
        const ws = await findWs();
        if (ws && ["active", "trialing"].includes(status)) {
          await activate(ws, status === "trialing" ? "trialing" : "active", false);
        }
        break;
      }
      case "subscription.scheduled_cancel": {
        const ws = await findWs();
        if (ws) {
          await Subscription.findOneAndUpdate(
            { workspaceId: ws },
            { cancelAtPeriodEnd: true, cancelledAt: new Date() },
          );
          await Workspace.findByIdAndUpdate(ws, {
            "subscription.cancelAtPeriodEnd": true,
          });
        }
        break;
      }
      case "subscription.canceled":
      case "subscription.expired": {
        const ws = await findWs();
        if (ws) {
          await downgradeToTrial(ws, subId);
          // An expiry (as opposed to a user-initiated cancel, which already
          // emailed) usually means a failed renewal — nudge them to fix it.
          if (eventType === "subscription.expired") {
            await emailOwner(ws, (owner) =>
              sendPaymentFailedEmail({ to: owner.email, name: owner.name }),
            );
          }
        }
        break;
      }
      case "subscription.past_due": {
        const ws = await findWs();
        if (ws) {
          await Workspace.findByIdAndUpdate(ws, {
            "subscription.status": "past_due",
          });
          await Subscription.findOneAndUpdate(
            { workspaceId: ws },
            { status: "past_due", lastPaymentStatus: "failed" },
          );
        }
        break;
      }
      default:
        logger.info(`[Creem webhook] ignored event ${eventType}`);
    }
  } catch (err) {
    logger.error("[Creem webhook] processing error", { err: err.message });
  }
});

module.exports = {
  getPlans,
  getSubscription,
  getInvoices,
  initiatePayment,
  confirmPayment,
  cancelSubscription,
  selectPlan,
  handleXenditWebhook,
  createLemonCheckout,
  getBillingPortal,
  handleLemonSqueezyWebhook,
  getPaddleCheckoutInfo,
  getPaddlePortal,
  handlePaddleWebhook,
  createCreemCheckout,
  createCreemAddonCheckout,
  applyAddonEvent,
  getCreemPortal,
  handleCreemWebhook,
};
