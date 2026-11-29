/**
 * "Get listed" — a brand-new hotel fills the listing wizard: profile, readiness
 * per site, AI/template listing text, the copy-paste pack, per-site progress,
 * the done-for-you request and the admin view. AI is not required (template
 * fallback is tested when no key is set).
 * Run: node scripts/testListing.js
 */
require("dotenv").config();
const mongoose = require("mongoose");
let pass = 0, fail = 0;
const ok = (c, l, x) => { if (c) { pass++; console.log("  PASS  " + l); } else { fail++; console.log("  FAIL  " + l + (x !== undefined ? `  (${JSON.stringify(x).slice(0, 400)})` : "")); } };
const resMock = () => {
  const r = { code: 200, headers: {} };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.send = (b) => { r.sent = b; return r; };
  return r;
};
const call = async (fn, req) => {
  const r = resMock();
  let err = null;
  await fn(req, r, (e) => { err = e; });
  return { r, err };
};

(async () => {
  // Never send real admin email from a test.
  require("../src/services/emailService").sendEmail = async () => ({ ok: true });
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
  const Workspace = require("../src/models/Workspace");
  const Property = require("../src/models/Property");
  const RoomType = require("../src/models/RoomType");
  const ListingProfile = require("../src/models/ListingProfile");
  const AdminEvent = require("../src/models/AdminEvent");
  const c = require("../src/controllers/listingController");

  let ws;
  try {
    ws = await Workspace.create({ name: "Fresh Villa " + Date.now(), owner: new mongoose.Types.ObjectId(), industry: "hospitality", subscription: { plan: "hotel_pro", status: "active" } });
    const user = { _id: new mongoose.Types.ObjectId(), name: "Made Owner", email: "owner@freshvilla.test" };
    const req = (body = {}, extra = {}) => ({ body, query: {}, params: {}, workspace: ws, user, ...extra });

    console.log("\n1. No property yet → clear 404");
    let { err } = await call(c.getListing, req());
    ok(err && /property first/i.test(err.message), "asks to add the property first", err?.message);

    console.log("\n2. Profile is created with sensible defaults");
    const prop = await Property.create({ workspaceId: ws._id, name: "Fresh Villa", currency: "IDR", propertyType: "villa" });
    let { r } = await call(c.getListing, req());
    ok(r.body?.success && r.body.profile, "profile returned");
    ok(r.body.profile.targets.join() === "booking_com,airbnb", "default targets Booking.com + Airbnb", r.body.profile.targets);
    ok(r.body.profile.business.contactEmail === user.email, "contact email prefilled from the user");
    ok(r.body.readiness.sites.length === 2 && r.body.readiness.sites.every((s) => !s.ready), "nothing is ready yet");

    console.log("\n3. Update targets, business, policies, content (with limits)");
    ({ r } = await call(c.updateListing, req({
      targets: ["booking_com", "airbnb", "agoda", "myspace"],
      mode: "self",
      business: { entityType: "company", legalName: "PT Fresh Villa Bali", ownerName: "Made", contactEmail: "stay@freshvilla.test", contactPhone: "+62 812 000", licenseNumber: "NIB123", yearOpened: "2026" },
      policies: { cancellation: "flexible", prepayment: "deposit", minStayNights: 99 },
      content: { airbnbTitle: "x".repeat(80) },
    })));
    ok(r.body.profile.targets.join() === "booking_com,airbnb,agoda", "unknown site dropped", r.body.profile.targets);
    ok(r.body.profile.sites.some((s) => s.ota === "agoda"), "progress row added for Agoda");
    ok(r.body.profile.business.yearOpened === 2026, "year parsed to number");
    ok(r.body.profile.policies.minStayNights === 30, "min stay clamped to 30");
    ok(r.body.profile.content.airbnbTitle.length === 50, "Airbnb title capped at 50");

    console.log("\n4. Fill property + rooms → readiness climbs to ready");
    const photos = Array.from({ length: 12 }, (_, i) => ({ url: `https://img.test/${i}.jpg`, position: i }));
    await Property.updateOne({ _id: prop._id }, { $set: {
      address: "Jl. Pantai 1", city: "Canggu", country: "Indonesia", latitude: -8.65, longitude: 115.13,
      photos, amenities: ["Free WiFi", "Swimming pool", "Garden", "Free parking", "Air conditioning"],
    } });
    await RoomType.create({ workspaceId: ws._id, propertyId: prop._id, name: "Pool Villa", unitsCount: 3, maxOccupancy: 2, bedConfig: "1 king bed", sizeSqm: 60, baseRate: 1500000, photos: [{ url: "https://img.test/r.jpg" }] });
    ({ r } = await call(c.generateListing, req({ tone: "romantic" })));
    ok(r.body?.success, "listing text generated (ai=" + r.body?.ai + ")");
    ok((r.body.profile.content.description || "").length >= 150, "description long enough", r.body.profile.content.description?.length);
    ok((r.body.profile.content.airbnbTitle || "").length <= 50, "Airbnb title within 50");
    const bcom = r.body.readiness.sites.find((s) => s.ota === "booking_com");
    const abnb = r.body.readiness.sites.find((s) => s.ota === "airbnb");
    ok(bcom.ready, "Booking.com ready", bcom.missing);
    ok(abnb.ready, "Airbnb ready", abnb.missing);

    console.log("\n5. Listing pack");
    ({ r } = await call(c.downloadPack, req()));
    ok(/LISTING PACK — Fresh Villa/.test(r.sent || ""), "pack has the property name");
    ok(/PT Fresh Villa Bali/.test(r.sent) && /Pool Villa/.test(r.sent) && /1 king bed/.test(r.sent), "pack has legal name + rooms");
    ok(/attachment/.test(r.headers["Content-Disposition"] || ""), "served as a download");

    console.log("\n6. Per-site progress");
    ({ r } = await call(c.updateSite, req({ status: "submitted" }, { params: { ota: "booking_com" } })));
    ok(r.body.profile.sites.find((s) => s.ota === "booking_com").status === "submitted", "Booking.com marked submitted");
    ({ err } = await call(c.updateSite, req({ status: "bogus" }, { params: { ota: "booking_com" } })));
    ok(err && /unknown status/i.test(err.message), "bad status rejected");
    ({ err } = await call(c.updateSite, req({ status: "live" }, { params: { ota: "myspace" } })));
    ok(err && /unknown booking site/i.test(err.message), "bad site rejected");
    ({ r } = await call(c.updateSite, req({ status: "live", otaHotelId: "12 34<script>" }, { params: { ota: "booking_com" } })));
    ok(r.body.profile.sites.find((s) => s.ota === "booking_com").otaHotelId === "1234script", "hotel id sanitised");

    console.log("\n7. Done-for-you request");
    ({ r } = await call(c.requestAssist, req({ preferredTime: "Monday 10am" })));
    ok(r.body.profile.mode === "assisted" && r.body.profile.assisted.status === "requested", "request recorded");
    await new Promise((x) => setTimeout(x, 300));
    ok(await AdminEvent.exists({ type: "listing_assist", workspaceId: ws._id }), "admin event recorded");
    ({ r } = await call(c.requestAssist, req({})));
    ok((await AdminEvent.countDocuments({ type: "listing_assist", workspaceId: ws._id })) === 1, "second click doesn't spam the team");

    console.log("\n8. Admin");
    ({ r } = await call(c.adminListListings, { query: { assisted: "1" } }));
    const mine = r.body.listings.find((l) => String(l.workspaceId) === String(ws._id));
    ok(mine && mine.propertyName === "Fresh Villa", "admin sees the request");
    ({ r } = await call(c.adminListingPack, { params: { id: mine._id } }));
    ok(/Pool Villa/.test(r.body.pack), "admin can open the pack");
    ({ r } = await call(c.adminUpdateListing, { params: { id: mine._id }, body: { assistedStatus: "in_progress", site: { ota: "airbnb", status: "live", otaHotelId: "998877" } } }));
    ok(r.body.profile.assisted.status === "in_progress", "admin moves setup to in progress");
    ok(r.body.profile.sites.find((s) => s.ota === "airbnb").status === "live", "admin marks Airbnb live");
  } catch (e) {
    fail++;
    console.log("  FAIL  crashed: " + e.stack);
  } finally {
    if (ws) {
      const AdminEvent = require("../src/models/AdminEvent");
      await Promise.all([
        RoomType.deleteMany({ workspaceId: ws._id }),
        Property.deleteMany({ workspaceId: ws._id }),
        ListingProfile.deleteMany({ workspaceId: ws._id }),
        AdminEvent.deleteMany({ workspaceId: ws._id }),
        require("../src/models/Notification").deleteMany({ workspaceId: ws._id }),
        Workspace.deleteMany({ _id: ws._id }),
      ]).catch(() => {});
    }
    await mongoose.disconnect();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
