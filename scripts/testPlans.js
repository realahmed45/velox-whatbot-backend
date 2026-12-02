/**
 * Three plans + Creem add-on + plan limits.
 *  - /billing/plans lists Starter / Pro / Business with the right prices
 *  - Creem is sandbox unless CREEM_ENV=production
 *  - Starter: 2 channels, 10 rooms, 1 login; extra-channel add-on via webhook
 *  - Business: unlimited logins
 *  - No per-booking commission
 * Run: node scripts/testPlans.js
 */
require("dotenv").config();
delete process.env.CREEM_ENV;
process.env.CREEM_API_KEY = "creem_live_key_for_tests";
process.env.CREEM_PRODUCT_EXTRA_CHANNEL = "prod_addon_test";
process.env.CREEM_PRODUCT_STARTER_MONTHLY = "prod_starter_m";
process.env.CREEM_PRODUCT_PRO_MONTHLY = "prod_pro_m";
process.env.CREEM_WEBHOOK_SECRET = "whsec_test";
const mongoose = require("mongoose");
let pass = 0, fail = 0;
const ok = (c, l, x) => { if (c) { pass++; console.log("  PASS  " + l); } else { fail++; console.log("  FAIL  " + l + (x !== undefined ? `  (${JSON.stringify(x)})` : "")); } };
const resMock = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; r.sendStatus = (c) => { r.code = c; return r; }; return r; };

(async () => {
  const plans = require("../src/config/plans");
  const creem = require("../src/config/creem");
  const billing = require("../src/controllers/billingController");

  console.log("\n1. Catalog");
  let r = resMock();
  await billing.getPlans({}, r, (e) => { throw e; });
  const ids = r.body.plans.map((p) => p.id);
  ok(ids.join() === "hotel_starter,hotel_pro,hotel_business", "three plans in order", ids);
  const price = Object.fromEntries(r.body.plans.map((p) => [p.id, [p.monthlyPrice, p.annualPrice]]));
  ok(price.hotel_starter.join() === "49,490" && price.hotel_pro.join() === "89,890" && price.hotel_business.join() === "139,1390", "prices match", price);
  ok(r.body.plans.find((p) => p.id === "hotel_pro").recommended, "Pro is most popular");
  ok(r.body.addons[0]?.id === "extra_channel" && r.body.addons[0].priceMonthly === 10, "extra channel add-on $10");
  ok(r.body.sandbox === false && creem.ENVIRONMENT === "production" && creem.API_BASE === "https://api.creem.io", "Creem is LIVE by default (sandbox only with a test key)");
  ok(plans.SOCIAL_BOOKING_COMMISSION_RATE === 0, "no per-booking commission");
  ok(!r.body.plans.some((p) => p.highlights.join(" ").match(/10%|commission/i)), "no commission copy in plans");

  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
  const Workspace = require("../src/models/Workspace");
  const Property = require("../src/models/Property");
  const RoomType = require("../src/models/RoomType");
  const limits = require("../src/services/planLimits");

  let ws;
  try {
    ws = await Workspace.create({ name: "Plan Test " + Date.now(), owner: new mongoose.Types.ObjectId(), industry: "hospitality", subscription: { plan: "hotel_starter", status: "active" } });
    const prop = await Property.create({ workspaceId: ws._id, name: "Plan Test Inn" });

    console.log("\n2. Starter limits");
    prop.channel.wubookOnboarding = [{ ota: "booking_com", state: "live" }, { ota: "airbnb", state: "awaiting_approval" }];
    await prop.save();
    let err = null;
    try { limits.assertChannelSlot(ws, prop, "expedia"); } catch (e) { err = e; }
    ok(err && err.status === 402 && err.code === "extra_channel_required" && /\$10\/month/.test(err.message), "3rd channel blocked with add-on hint", err?.message);
    err = null;
    try { limits.assertChannelSlot(ws, prop, "agoda"); } catch (e) { err = e; }
    ok(err && err.code === "extra_channel_required" && /Agoda/.test(err.message) && /Pro for 5/.test(err.message), "Starter: 3rd site (Agoda) needs a $10 extra channel", err?.message);
    ok(require("../src/config/otaCatalog").resolve("vrbo") === null, "sites not in both Beds24 and Nobeds are not offered");
    err = null;
    try { limits.assertChannelSlot(ws, prop, "airbnb"); } catch (e) { err = e; }
    ok(!err, "reconnecting an existing channel is allowed");

    await RoomType.create({ workspaceId: ws._id, propertyId: prop._id, name: "A", unitsCount: 8 });
    err = null;
    try { await limits.assertRoomCapacity(ws, prop._id, 3); } catch (e) { err = e; }
    ok(err && /up to 10 rooms/.test(err.message) && /Pro/.test(err.message), "11th room blocked → upgrade to Pro", err?.message);
    err = null;
    try { await limits.assertRoomCapacity(ws, prop._id, 2); } catch (e) { err = e; }
    ok(!err, "exactly 10 rooms allowed");

    err = null;
    try { limits.assertSeat(ws); } catch (e) { err = e; }
    ok(err && /1 login/.test(err.message), "Starter can't invite staff", err?.message);

    console.log("\n3. Extra-channel add-on via Creem webhook");
    await billing.applyAddonEvent({ workspaceId: ws._id, subId: "sub_add_1", addonId: "extra_channel", eventType: "checkout.completed" });
    await billing.applyAddonEvent({ workspaceId: ws._id, subId: "sub_add_1", addonId: "extra_channel", eventType: "subscription.active" });
    let fresh = await Workspace.findById(ws._id);
    ok(fresh.subscription.addons.extraChannels === 1, "duplicate events count once", fresh.subscription.addons);
    err = null;
    try { limits.assertChannelSlot(fresh, prop, "expedia"); } catch (e) { err = e; }
    ok(!err, "3rd channel allowed after add-on");
    ok(plans.workspaceAllowance(fresh).otaChannels === 2 && plans.workspaceAllowance(fresh).extraChannels === 1, "allowance = 2 included + 1 extra");
    prop.channel.wubookOnboarding.push({ ota: "expedia", state: "awaiting_approval" });
    await prop.save();
    err = null;
    try { limits.assertChannelSlot(fresh, prop, "agoda"); } catch (e) { err = e; }
    ok(err && err.code === "extra_channel_required", "extra used up → next site needs another add-on");
    prop.channel.wubookOnboarding = prop.channel.wubookOnboarding.filter((o) => o.ota !== "expedia");
    await prop.save();
    // Cancel arrives without metadata → found by sub id.
    await billing.applyAddonEvent({ subId: "sub_add_1", addonId: "extra_channel", eventType: "subscription.canceled" });
    fresh = await Workspace.findById(ws._id);
    ok(fresh.subscription.addons.extraChannels === 0, "cancel removes the add-on");

    console.log("\n4. Pro / Business");
    fresh.subscription.plan = "hotel_pro";
    fresh.members = [{ user: new mongoose.Types.ObjectId(), role: "agent" }];
    err = null;
    try { limits.assertSeat(fresh); } catch (e) { err = e; }
    ok(!err, "Pro: 2nd login allowed");
    fresh.members.push({ user: new mongoose.Types.ObjectId(), role: "agent" });
    err = null;
    try { limits.assertSeat(fresh); } catch (e) { err = e; }
    ok(err && /3 logins/.test(err.message), "Pro: 4th login blocked", err?.message);
    err = null;
    fresh.subscription.addons.extraChannels = 0;
    prop.channel.wubookOnboarding = ["booking_com", "airbnb", "expedia", "trip_com"].map((ota) => ({ ota, state: "live" }));
    try { limits.assertChannelSlot(fresh, prop, "agoda"); } catch (e) { err = e; }
    ok(!err && plans.workspaceAllowance(fresh).otaChannels === 5, "Pro: 5 booking sites included");
    prop.channel.wubookOnboarding.push({ ota: "agoda", state: "live" });
    err = null;
    try { limits.assertChannelSlot(fresh, prop, "hostelworld"); } catch (e) { err = e; }
    ok(err && err.code === "extra_channel_required" && /Business for all 6/.test(err.message), "Pro: the 6th site is a $10 extra (or Business)", err?.message);
    fresh.subscription.plan = "hotel_business";
    err = null;
    try { limits.assertChannelSlot(fresh, prop, "hostelworld"); } catch (e) { err = e; }
    ok(!err && plans.workspaceAllowance(fresh).otaChannels === 6, "Business: all 6 booking sites");
    err = null;
    try { limits.assertSeat(fresh); } catch (e) { err = e; }
    ok(!err, "Business: unlimited logins");
    ok(plans.workspaceAllowance(fresh).rooms === 60, "Business: 60 rooms");

    console.log("\n5. Webhook routes add-on events away from the main plan");
    const crypto = require("crypto");
    process.env.CREEM_WEBHOOK_SECRET = process.env.CREEM_WEBHOOK_SECRET || "whsec_test";
    await Workspace.updateOne({ _id: ws._id }, { $set: { "subscription.plan": "hotel_starter" } });
    const body = Buffer.from(JSON.stringify({ eventType: "checkout.completed", object: { id: "ch_1", metadata: { workspace_id: String(ws._id), addon: "extra_channel" }, subscription: { id: "sub_add_2", status: "active" }, product: { id: "prod_addon_test" } } }));
    const secret = require("../src/config/creem").WEBHOOK_SECRET;
    if (secret) {
      const sig = crypto.createHmac("sha256", secret).update(body).digest("hex");
      r = resMock();
      await billing.handleCreemWebhook({ body, headers: { "creem-signature": sig } }, r, (e) => { throw e; });
      await new Promise((x) => setTimeout(x, 500));
      fresh = await Workspace.findById(ws._id);
      ok(fresh.subscription.plan === "hotel_starter" && fresh.subscription.addons.extraChannels === 1, "add-on checkout leaves plan as Starter, adds a channel", fresh.subscription);
      // Main plan checkout → Pro is activated.
      const body2 = Buffer.from(JSON.stringify({ eventType: "checkout.completed", object: { id: "ch_2", metadata: { workspace_id: String(ws._id), plan: "hotel_pro", cycle: "monthly" }, subscription: { id: "sub_main_1", status: "active" }, product: { id: "prod_pro_m" }, customer: { id: "cus_1" } } }));
      r = resMock();
      await billing.handleCreemWebhook({ body: body2, headers: { "creem-signature": crypto.createHmac("sha256", secret).update(body2).digest("hex") } }, r, (e) => { throw e; });
      await new Promise((x) => setTimeout(x, 1500));
      fresh = await Workspace.findById(ws._id);
      ok(fresh.subscription.plan === "hotel_pro" && fresh.subscription.status === "active", "plan checkout activates Pro", { plan: fresh.subscription.plan, status: fresh.subscription.status });
      r = resMock();
      await billing.handleCreemWebhook({ body: body2, headers: { "creem-signature": "bad" } }, r, () => {});
      ok(r.code === 401, "bad signature rejected");
    } else {
      console.log("  SKIP  (CREEM_WEBHOOK_SECRET is read at load time and not set locally)");
    }
  } catch (e) {
    fail++;
    console.log("  FAIL  crashed: " + e.stack);
  } finally {
    if (ws) {
      await Promise.all([
        RoomType.deleteMany({ workspaceId: ws._id }),
        Property.deleteMany({ workspaceId: ws._id }),
        require("../src/models/CommissionEntry").deleteMany({ workspaceId: ws._id }),
        require("../src/models/Subscription").deleteMany({ workspaceId: ws._id }),
        Workspace.deleteMany({ _id: ws._id }),
      ]).catch(() => {});
    }
    await mongoose.disconnect();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
