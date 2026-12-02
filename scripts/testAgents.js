/**
 * Agents: free signup (review first: pending, code hidden), Agent Terms
 * required, admin approval, code validation, hotel attribution, commission
 * rules (20% per paid month, 12 paid months, annual = one entry, never during
 * trial, no double counting), payout minimum, agent help queries and the
 * admin list.
 * Run: node scripts/testAgents.js
 */
require("dotenv").config();
delete process.env.TURNSTILE_SECRET_KEY;
delete process.env.ADMIN_NOTIFY_EMAIL; // no real emails from tests
delete process.env.BREVO_API_KEY;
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
  const CommissionEntry = require("../src/models/CommissionEntry");
  const AgentQuery = require("../src/models/AgentQuery");
  const ctrl = require("../src/controllers/consultantController");
  const admin = require("../src/controllers/adminController");
  const queries = require("../src/controllers/agentQueryController");
  const { recordRevenue } = require("../src/services/commissionService");
  const { agentProgram } = require("../src/config/agentProgram");

  const email = `agent.test.${Date.now()}@botlify-test.dev`;
  let user, consultant, ws, ws2;
  try {
    console.log("\n1. Free signup → pending review");
    const body = {
      fullName: "Ana Agent", email, password: "Sunny-Lisbon-2026!", phone: "+351 912 345 678",
      country: "PT", city: "Lisbon", companyName: "Lisbon Hotel Partners", languages: ["English", "Portuguese"],
      expectedHotels: 25, heardFrom: "A friend", acceptTerms: true,
      payout: { method: "wise", wiseEmail: "Ana@Wise.dev", iban: "pt50 0002 0123" },
    };
    let { r, err } = await call(ctrl.signup, { body: { ...body, acceptTerms: false } });
    ok(err && /Agent Terms/.test(err.message), "terms must be accepted", err?.message);
    ({ r, err } = await call(ctrl.signup, { body }));
    ok(!err && r.code === 201 && r.body.token, "signup returns a session", err?.message);
    ok(r.body.consultant?.status === "pending" && r.body.consultant.code === null, "pending, code hidden from the agent", r.body.consultant);
    user = await User.findOne({ email });
    consultant = await Consultant.findOne({ userId: user._id });
    ok(user && user.role === "consultant" && user.isEmailVerified, "user created as agent, no verification wall");
    ok(/^BOT-[A-HJ-NP-Z2-9]{5}$/.test(consultant?.code || ""), "unique BOT- code reserved", consultant?.code);
    ok(consultant.termsAcceptedAt && consultant.termsVersion === agentProgram.termsVersion, "terms acceptance recorded");
    ok(consultant.city === "Lisbon" && consultant.country === "PT" && consultant.languages.length === 2 && consultant.expectedHotels === 25, "profile fields saved");
    ok(consultant.payout?.method === "wise" && consultant.payout.wiseEmail === "ana@wise.dev" && consultant.payout.iban === "PT50 0002 0123", "Wise payout saved", consultant.payout);

    console.log("\n2. Validation errors");
    ({ err } = await call(ctrl.signup, { body: { ...body } }));
    ok(err && /already has a Botlify account/.test(err.message), "duplicate email rejected", err?.message);
    ({ err } = await call(ctrl.signup, { body: { email: "x@y.dev", password: "Sunny-Lisbon-2026!", acceptTerms: true } }));
    ok(err && /full name/.test(err.message) && /country/.test(err.message), "missing fields named", err?.message);

    console.log("\n3. Review first: code only works after approval");
    ({ r } = await call(ctrl.validateCode, { params: { code: consultant.code } }));
    ok(r.body.valid === false, "pending code does not link hotels");
    ({ r, err } = await call(admin.approveConsultant, { params: { id: consultant._id }, admin: { email: "admin@test" } }));
    ok(!err && r.body.consultant.status === "approved", "admin approves", err?.message);
    ({ r } = await call(ctrl.validateCode, { params: { code: consultant.code.toLowerCase() } }));
    ok(r.body.valid && r.body.consultantName === "Ana Agent", "approved code valid (case-insensitive)", r.body);
    ({ r } = await call(ctrl.getMe, { user }));
    ok(r.body.consultant.code === consultant.code && r.body.program.payoutMinimum === agentProgram.payoutMinimum, "agent now sees code + program", r.body.program);

    console.log("\n4. Hotel attribution");
    ws = await Workspace.create({ name: "Agent Test Hotel " + Date.now(), owner: new mongoose.Types.ObjectId(), industry: "hospitality", subscription: { plan: "hotel_pro", status: "trialing" } });
    await Property.create({ workspaceId: ws._id, name: "Agent Test Hotel", city: "Porto", country: "Portugal" });
    ({ r, err } = await call(ctrl.attribute, { body: { code: ` ${consultant.code.toLowerCase()} ` }, workspace: ws, user: { _id: ws.owner } }));
    ok(!err && r.body.success, "hotel attributed with the code", err?.message);
    ({ err } = await call(ctrl.attribute, { body: { code: consultant.code }, workspace: await Workspace.findById(ws._id), user: { _id: ws.owner } }));
    ok(err && /already attributed/.test(err.message), "can't be re-attributed");

    console.log("\n5. Commission rules");
    const shares = () => CommissionEntry.find({ workspaceId: ws._id, kind: "consultant_share" }).lean();
    await recordRevenue({ workspaceId: ws._id, type: "saas", amount: 10, reference: "t-addon-trial", collected: true, months: 0 });
    ok((await shares()).length === 0, "no share before the first paid plan month (trial / add-on only)");
    for (let m = 1; m <= 13; m++) {
      await recordRevenue({ workspaceId: ws._id, type: "saas", amount: 89, reference: `t-plan-${m}`, collected: true, months: 1 });
    }
    let s = await shares();
    ok(s.length === agentProgram.months && s.every((x) => x.amount === 17.8), `exactly ${agentProgram.months} monthly shares of 20% × $89`, s.length);
    await recordRevenue({ workspaceId: ws._id, type: "saas", amount: 89, reference: "t-plan-1", collected: true, months: 1 });
    ok((await CommissionEntry.countDocuments({ workspaceId: ws._id, kind: "platform_revenue", reference: "t-plan-1" })) === 1, "same payment recorded once");
    await recordRevenue({ workspaceId: ws._id, type: "saas", amount: 10, reference: "t-addon-late", collected: true, months: 0 });
    ok((await shares()).length === agentProgram.months, "nothing after 12 paid months (add-ons too)");

    ws2 = await Workspace.create({ name: "Agent Annual Hotel " + Date.now(), owner: new mongoose.Types.ObjectId(), industry: "hospitality", acquisition: { consultantId: consultant._id, consultantCode: consultant.code, attributedAt: new Date() } });
    await recordRevenue({ workspaceId: ws2._id, type: "saas", amount: 890, reference: "t-annual-1", collected: true, months: 12 });
    await recordRevenue({ workspaceId: ws2._id, type: "saas", amount: 890, reference: "t-annual-2", collected: true, months: 12 });
    s = await CommissionEntry.find({ workspaceId: ws2._id, kind: "consultant_share" }).lean();
    ok(s.length === 1 && s[0].amount === 178, "annual plan: one entry = 20% × $890, then done", s.map((x) => x.amount));

    console.log("\n6. Payout minimum");
    ({ r } = await call(admin.listAgentPayouts, { query: {} }));
    let row = r.body.payable.find((p) => String(p.consultantId) === String(consultant._id));
    ok(row && row.balance === 391.6 && row.payout.method === "wise", "balance ≥ $50 is payable, with Wise details", row && { b: row.balance, m: row.payout.method });
    ({ r, err } = await call(admin.markAgentPayoutPaid, { params: { consultantId: consultant._id }, body: { payoutReference: "wise-123" }, admin: { email: "admin@test" } }));
    ok(!err && r.body.amount === 391.6 && r.body.count === 13, "mark paid settles the whole balance", r.body);
    await CommissionEntry.create({ workspaceId: ws._id, kind: "consultant_share", revenueType: "saas", amount: 20, currency: "USD", consultantId: consultant._id, period: "2026-12", status: "accrued" });
    ({ r } = await call(admin.listAgentPayouts, { query: {} }));
    ok(!r.body.payable.some((p) => String(p.consultantId) === String(consultant._id)) && r.body.rollingOver.some((p) => String(p.consultantId) === String(consultant._id)), "$20 balance rolls over");
    ({ err } = await call(admin.markAgentPayoutPaid, { params: { consultantId: consultant._id }, body: {}, admin: { email: "admin@test" } }));
    ok(err && /payout minimum/.test(err.message), "can't pay out below the minimum", err?.message);

    console.log("\n7. Agent help queries");
    ({ r, err } = await call(queries.create, { user, body: { category: "payout", subject: "When is payday?", message: "Hi, when do you send payouts?" } }));
    ok(!err && r.code === 201 && r.body.query.status === "open", "agent sends a query", err?.message);
    const qid = r.body.query._id;
    ({ r } = await call(queries.adminList, { query: { status: "open" } }));
    ok(r.body.queries.some((q) => String(q._id) === String(qid) && q.consultantId?.fullName === "Ana Agent"), "admin sees it with the agent's name");
    ({ r, err } = await call(queries.adminReply, { params: { id: qid }, body: { message: "Monthly, early in the month." }, admin: { email: "admin@test" } }));
    ok(!err && r.body.query.status === "answered" && r.body.query.messages.length === 2, "admin replies", err?.message);
    ({ r } = await call(queries.listMine, { user }));
    ok(r.body.queries[0]?.messages[1]?.from === "admin", "agent sees the answer");
    ({ r } = await call(queries.replyMine, { user, params: { id: qid }, body: { message: "Thanks!" } }));
    ok(r.body.query.status === "open" && r.body.query.lastFrom === "agent", "agent follow-up reopens it");

    console.log("\n8. Logged-in user applies via /apply (pending)");
    const u2 = await User.create({ name: "Owner Too", email: `agent.apply.${Date.now()}@botlify-test.dev`, password: "Sunny-Lisbon-2026!" });
    ({ r } = await call(ctrl.apply, { user: u2, body: { country: "TH", city: "Phuket", phone: "+66 1", expectedHotels: 5, acceptTerms: true } }));
    ok(r.body.consultant?.status === "pending" && r.body.consultant.city === "Phuket" && r.body.consultant.code === null, "apply → pending, code hidden");
    await Consultant.deleteOne({ userId: u2._id });
    await User.deleteOne({ _id: u2._id });

    console.log("\n9. Admin sees where the agent is from");
    ({ r } = await call(admin.listConsultants, { query: {} }));
    row = (r.body.consultants || []).find((c) => String(c._id) === String(consultant._id));
    ok(row && row.city === "Lisbon" && row.country === "PT" && row.hotelsSigned === 2, "admin list: city/country/hotels", row && { city: row.city, country: row.country, hotels: row.hotelsSigned });
  } catch (e) {
    fail++;
    console.log("  FAIL  crashed: " + e.stack);
  } finally {
    const wsIds = [ws?._id, ws2?._id].filter(Boolean);
    await Promise.all([
      Property.deleteMany({ workspaceId: { $in: wsIds } }),
      Workspace.deleteMany({ _id: { $in: wsIds } }),
      CommissionEntry.deleteMany({ workspaceId: { $in: wsIds } }),
      consultant ? AgentQuery.deleteMany({ consultantId: consultant._id }) : null,
      consultant ? Consultant.deleteMany({ _id: consultant._id }) : null,
      User.deleteMany({ email }),
      require("../src/models/AdminEvent").deleteMany({ userEmail: email }),
    ]).catch(() => {});
    await mongoose.disconnect();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
