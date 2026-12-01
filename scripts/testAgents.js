/**
 * Agents: free signup (user + agent + unique BOT- code), duplicate email,
 * code validation, hotel attribution, agent stats/hotels, profile edits and
 * the admin list showing where the agent is from.
 * Run: node scripts/testAgents.js
 */
require("dotenv").config();
delete process.env.TURNSTILE_SECRET_KEY;
const mongoose = require("mongoose");
let pass = 0, fail = 0;
const ok = (c, l, x) => { if (c) { pass++; console.log("  PASS  " + l); } else { fail++; console.log("  FAIL  " + l + (x !== undefined ? `  (${JSON.stringify(x).slice(0, 300)})` : "")); } };
const resMock = () => { const r = { code: 200 }; r.status = (c) => { r.code = c; return r; }; r.json = (b) => { r.body = b; return r; }; return r; };
const call = async (fn, req) => { const r = resMock(); let err = null; await fn(req, r, (e) => { err = e; }); return { r, err }; };

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
  const User = require("../src/models/User");
  const Consultant = require("../src/models/Consultant");
  const Workspace = require("../src/models/Workspace");
  const Property = require("../src/models/Property");
  const ctrl = require("../src/controllers/consultantController");
  const admin = require("../src/controllers/adminController");

  const email = `agent.test.${Date.now()}@botlify-test.dev`;
  let user, consultant, ws, ws2;
  try {
    console.log("\n1. Free signup");
    const body = {
      fullName: "Wayan Agent", email, password: "Sunny-Bali-2026!", phone: "+62 812 1111 2222",
      country: "ID", city: "Ubud", companyName: "Bali Hotel Partners", languages: ["English", "Bahasa Indonesia"],
      expectedHotels: 25, heardFrom: "A friend", payout: { bankName: "BCA", accountName: "Wayan Agent", accountNumber: "1234567890", iban: "id00 bca 123" },
    };
    let { r, err } = await call(ctrl.signup, { body });
    ok(!err && r.code === 201 && r.body.token, "signup returns a session", err?.message);
    consultant = r.body?.consultant;
    user = await User.findOne({ email });
    ok(user && user.role === "consultant" && user.isEmailVerified, "user created as agent, no verification wall");
    ok(/^BOT-[A-HJ-NP-Z2-9]{5}$/.test(consultant?.code || ""), "unique BOT- code issued", consultant?.code);
    ok(consultant.status === "approved", "auto-approved");
    ok(consultant.city === "Ubud" && consultant.country === "ID" && consultant.languages.length === 2 && consultant.expectedHotels === 25, "profile fields saved");
    ok(consultant.payout?.iban === "ID00 BCA 123", "payout incl. IBAN saved", consultant.payout);

    console.log("\n2. Validation errors");
    ({ err } = await call(ctrl.signup, { body: { ...body } }));
    ok(err && /already has a Botlify account/.test(err.message), "duplicate email rejected", err?.message);
    ({ err } = await call(ctrl.signup, { body: { email: "x@y.dev", password: "Sunny-Bali-2026!" } }));
    ok(err && /full name/.test(err.message) && /country/.test(err.message), "missing fields named", err?.message);

    console.log("\n3. Code validation");
    ({ r } = await call(ctrl.validateCode, { params: { code: consultant.code.toLowerCase() } }));
    ok(r.body.valid && r.body.consultantName === "Wayan Agent", "code valid (case-insensitive)", r.body);
    ({ r } = await call(ctrl.validateCode, { params: { code: "BOT-NOPE1" } }));
    ok(r.body.valid === false, "unknown code invalid");

    console.log("\n4. Hotel attribution");
    ws = await Workspace.create({ name: "Agent Test Villa " + Date.now(), owner: new mongoose.Types.ObjectId(), industry: "hospitality", subscription: { plan: "hotel_pro", status: "trialing" } });
    await Property.create({ workspaceId: ws._id, name: "Agent Test Villa", city: "Canggu", country: "Indonesia" });
    ({ r, err } = await call(ctrl.attribute, { body: { code: ` ${consultant.code.toLowerCase()} ` }, workspace: ws, user: { _id: ws.owner } }));
    ok(!err && r.body.success, "hotel attributed with the code", err?.message);
    const fresh = await Workspace.findById(ws._id).lean();
    ok(String(fresh.acquisition?.consultantId) === String(consultant._id), "workspace knows its agent");
    ({ err } = await call(ctrl.attribute, { body: { code: consultant.code }, workspace: await Workspace.findById(ws._id), user: { _id: ws.owner } }));
    ok(err && /already attributed/.test(err.message), "can't be re-attributed");

    console.log("\n5. Agent dashboard data");
    const authed = { user };
    ({ r } = await call(ctrl.getMe, authed));
    ok(r.body.stats.hotelsSigned === 1 && r.body.stats.activeHotels === 1, "stats: 1 hotel signed, 1 active", r.body.stats);
    ({ r } = await call(ctrl.myHotels, authed));
    ok(r.body.hotels[0]?.name === "Agent Test Villa" && r.body.hotels[0]?.city === "Canggu, Indonesia", "hotels list with property name + city", r.body.hotels[0]);
    ({ r } = await call(ctrl.updateMe, { user, body: { city: "Sanur", languages: ["English"], payout: { bankName: "Mandiri" } } }));
    ok(r.body.consultant.city === "Sanur" && r.body.consultant.payout.bankName === "Mandiri" && r.body.consultant.payout.accountNumber === "1234567890", "profile edit keeps other payout fields");

    console.log("\n6. Logged-in user joins via /apply (auto-approved)");
    const u2 = await User.create({ name: "Owner Too", email: `agent.apply.${Date.now()}@botlify-test.dev`, password: "Sunny-Bali-2026!" });
    ({ r } = await call(ctrl.apply, { user: u2, body: { country: "TH", city: "Phuket", phone: "+66 1", expectedHotels: 5 } }));
    ok(r.body.consultant?.status === "approved" && r.body.consultant.city === "Phuket" && /^BOT-/.test(r.body.consultant.code), "apply auto-approves with new fields");
    await Consultant.deleteOne({ userId: u2._id });
    await User.deleteOne({ _id: u2._id });

    console.log("\n7. Admin sees where the agent is from");
    ({ r } = await call(admin.listConsultants, { query: {} }));
    const row = (r.body.consultants || []).find((c) => String(c._id) === String(consultant._id));
    ok(row && row.city === "Sanur" && row.country === "ID" && row.hotelsSigned === 1, "admin list: city/country/hotels", row && { city: row.city, country: row.country, hotels: row.hotelsSigned });
  } catch (e) {
    fail++;
    console.log("  FAIL  crashed: " + e.stack);
  } finally {
    await Promise.all([
      ws ? Property.deleteMany({ workspaceId: ws._id }) : null,
      ws ? Workspace.deleteMany({ _id: ws._id }) : null,
      consultant ? Consultant.deleteMany({ _id: consultant._id }) : null,
      User.deleteMany({ email }),
      require("../src/models/AdminEvent").deleteMany({ userEmail: email }),
    ]).catch(() => {});
    await mongoose.disconnect();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
