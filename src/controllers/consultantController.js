/**
 * consultantController — the agent program (UI name: "agents").
 *
 *   GET  /api/consultants/validate/:code → PUBLIC referral-code check (approved agents only)
 *   GET  /api/consultants/program        → PUBLIC rate / months / payout minimum
 *   POST /api/consultants/signup         → PUBLIC free agent signup → status "pending"
 *   POST /api/consultants/apply          → logged-in user applies → status "pending"
 * Review first: an admin approves the agent (/admin → Agents), which emails
 * them their code. Until then the code is hidden and doesn't link hotels.
 *   GET  /api/consultants/me             → profile + earnings stats + ledger
 *   PUT  /api/consultants/me             → update profile / payout details
 *   GET  /api/consultants/me/hotels      → hotels this agent signed
 *   POST /api/consultants/attribute      → hotel owner enters an agent code
 *
 * Money math lives in commissionService; this file only reads the ledger.
 */
const asyncHandler = require("express-async-handler");
const Consultant = require("../models/Consultant");
const CommissionEntry = require("../models/CommissionEntry");
const Workspace = require("../models/Workspace");
const logger = require("../utils/logger");
const User = require("../models/User");
const { generateAccessToken, generateRefreshToken } = require("../utils/jwt");
const { validatePassword } = require("../utils/passwordPolicy");

const { agentProgram } = require("../config/agentProgram");

const str = (v, max) => String(v ?? "").trim().slice(0, max);

/** What the agent sees: the code only once approved. */
function publicConsultant(c) {
  if (!c) return c;
  const o = c.toObject ? c.toObject() : { ...c };
  if (o.status !== "approved") o.code = null;
  return o;
}

/** Signup + apply must tick "I agree to the Agent Terms". */
function assertTerms(b, res) {
  if (b?.acceptTerms !== true && b?.acceptTerms !== "true") {
    res.status(400);
    throw new Error("Please agree to the Agent Terms to join.");
  }
}

/** Tell the team a new agent is waiting for review (best-effort). */
function notifyAdminNewAgent(consultant, email) {
  const to = process.env.ADMIN_NOTIFY_EMAIL;
  if (!to) return;
  const esc = (s) => String(s || "").replace(/[<>&"]/g, "");
  require("../services/emailService")
    .sendEmail({
      to,
      subject: `New agent to review: ${consultant.fullName || email}`,
      html: `<p><b>${esc(consultant.fullName)}</b> (${esc(email)}) applied to be a Botlify agent.</p>
        <p>${esc(consultant.city)}, ${esc(consultant.country)} · ${esc((consultant.languages || []).join(", "))} · reaches ~${consultant.expectedHotels || 0} hotels</p>
        <p>Review and approve in Admin → Agents.</p>`,
    })
    .catch((e) => logger.warn("[agent] admin notify failed", { err: e.message }));
}

/** Every editable agent field, sanitised. Only keys present in `b` are returned. */
function profileFields(b = {}) {
  const out = {};
  if (b.fullName != null) out.fullName = str(b.fullName, 200);
  if (b.phone != null) out.phone = str(b.phone, 50);
  if (b.country != null) out.country = str(b.country, 60);
  if (b.city != null) out.city = str(b.city, 100);
  if (b.companyName != null) out.companyName = str(b.companyName, 200);
  if (b.heardFrom != null) out.heardFrom = str(b.heardFrom, 200);
  if (b.expectedHotels != null && Number.isFinite(Number(b.expectedHotels)))
    out.expectedHotels = Math.max(0, Math.min(100000, Math.round(Number(b.expectedHotels))));
  if (Array.isArray(b.languages))
    out.languages = b.languages.map((l) => str(l, 40)).filter(Boolean).slice(0, 20);
  return out;
}

function payoutFields(p = {}, current = {}) {
  const out = { ...(current.toObject ? current.toObject() : current) };
  if (p.bankName != null) out.bankName = str(p.bankName, 200);
  if (p.accountName != null) out.accountName = str(p.accountName, 200);
  if (p.accountNumber != null) out.accountNumber = str(p.accountNumber, 100);
  if (p.iban != null) out.iban = str(p.iban, 60).toUpperCase();
  if (p.swift != null) out.swift = str(p.swift, 20).toUpperCase();
  if (p.notes != null) out.notes = str(p.notes, 1000);
  if (p.method != null && ["", "wise", "bank"].includes(String(p.method))) out.method = String(p.method);
  if (p.wiseEmail != null) out.wiseEmail = str(p.wiseEmail, 200).toLowerCase();
  if (p.channelCode != null) out.channelCode = str(p.channelCode, 40).toUpperCase();
  // Any ISO-4217 code; agents are paid in USD unless they ask otherwise.
  if (p.currency != null && /^[A-Z]{3}$/.test(String(p.currency).toUpperCase())) out.currency = String(p.currency).toUpperCase();
  return out;
}

const normalizeCode = (code) => String(code || "").trim().toUpperCase();

// @GET /validate/:code — PUBLIC. Only approved agents validate.
const validateCode = asyncHandler(async (req, res) => {
  const code = normalizeCode(req.params.code);
  const consultant = code
    ? await Consultant.findOne({ code, status: "approved" })
        .select("fullName")
        .lean()
    : null;
  res.json({
    valid: !!consultant,
    consultantName: consultant?.fullName || null,
  });
});

// @POST /apply — create a pending agent profile for the logged-in user.
const apply = asyncHandler(async (req, res) => {
  const existing = await Consultant.findOne({ userId: req.user._id });
  if (existing) {
    return res.json({
      success: true,
      consultant: publicConsultant(existing),
      message: "You have already applied",
    });
  }

  const b = req.body || {};
  assertTerms(b, res);
  // Review first: pending until an admin approves (then the code is emailed).
  const consultant = await Consultant.create({
    userId: req.user._id,
    status: "pending",
    termsAcceptedAt: new Date(),
    termsVersion: agentProgram.termsVersion,
    fullName: str(b.fullName || req.user.name, 200),
    ...profileFields({ ...b, fullName: undefined }),
    payout: payoutFields(b.payout || {}),
  });

  // Flag the account as an agent — but never demote a user who actually
  // owns a workspace ("owner" is also the signup default, so only flip it for
  // users with no owned workspace).
  try {
    if (req.user.role === "owner") {
      const ownsWorkspace = await Workspace.exists({ owner: req.user._id });
      if (!ownsWorkspace) {
        req.user.role = "consultant";
        await req.user.save();
      }
    }
  } catch (e) {
    logger.warn("[agent] role update failed", { err: e.message });
  }

  notifyAdminNewAgent(consultant, req.user.email);
  logger.info(
    `[agent] application user=${req.user._id} code=${consultant.code} (pending review)`,
  );
  res.status(201).json({ success: true, consultant: publicConsultant(consultant) });
});

// @POST /signup — PUBLIC. Free agent signup: creates the login AND the agent
// profile in one go, issues the unique code, and returns a session.
const signup = asyncHandler(async (req, res) => {
  const b = req.body || {};
  const name = str(b.fullName || b.name, 200);
  const email = str(b.email, 200).toLowerCase();
  const password = String(b.password || "");
  const phone = str(b.phone, 50);
  const country = str(b.country, 60);
  const city = str(b.city, 100);

  const missing = [];
  if (!name) missing.push("full name");
  if (!/^\S+@\S+\.\S+$/.test(email)) missing.push("a valid email");
  if (!password) missing.push("password");
  if (!phone) missing.push("phone");
  if (!country) missing.push("country");
  if (!city) missing.push("city");
  if (missing.length) {
    res.status(400);
    throw new Error(`Please add your ${missing.join(", ")}.`);
  }
  assertTerms(b, res);
  const pw = validatePassword(password, { email, name });
  if (!pw.ok) {
    res.status(400);
    throw new Error(pw.message);
  }
  if (await User.exists({ email })) {
    res.status(409);
    throw new Error("This email already has a Botlify account. Sign in on the agent sign-in page (Google or password) and we'll take you to finish your agent profile.");
  }

  const user = await User.create({
    name,
    email,
    password,
    phone,
    role: "consultant",
    // Agents use the program right away; no hotel plan, no verification wall.
    isEmailVerified: true,
  });
  let consultant;
  try {
    consultant = await Consultant.create({
      userId: user._id,
      status: "pending",
      termsAcceptedAt: new Date(),
      termsVersion: agentProgram.termsVersion,
      ...profileFields({ ...b, fullName: name, phone, country, city }),
      payout: payoutFields(b.payout || {}),
    });
  } catch (err) {
    // Never leave a half-created account behind.
    await User.deleteOne({ _id: user._id }).catch(() => {});
    throw err;
  }

  try {
    const { record } = require("../services/adminEvents");
    record("agent_signup", {
      userId: user._id,
      userEmail: user.email,
      userName: user.name,
      message: `New agent to review: ${name} (${city}, ${country})`,
      meta: { consultantId: consultant._id, code: consultant.code },
    });
  } catch {
    /* best-effort */
  }
  notifyAdminNewAgent(consultant, email);
  logger.info(`[agent] signup user=${user._id} code=${consultant.code} (pending review)`);

  res.status(201).json({
    success: true,
    token: generateAccessToken(user._id),
    refreshToken: generateRefreshToken(user._id),
    user,
    consultant: publicConsultant(consultant),
  });
});

/** Aggregate an agent's share ledger into per-currency status sums. */
async function earningsByCurrency(consultantId) {
  const sums = await CommissionEntry.aggregate([
    { $match: { kind: "consultant_share", consultantId } },
    {
      $group: {
        _id: { currency: "$currency", status: "$status" },
        total: { $sum: "$amount" },
      },
    },
  ]);
  const byCurrency = {};
  for (const row of sums) {
    const cur = row._id.currency || "USD";
    byCurrency[cur] = byCurrency[cur] || {
      currency: cur,
      accrued: 0,
      verified: 0,
      paid: 0,
    };
    const status = row._id.status;
    if (status === "accrued") byCurrency[cur].accrued += row.total;
    else if (status === "verified" || status === "invoiced")
      byCurrency[cur].verified += row.total;
    else if (status === "paid") byCurrency[cur].paid += row.total;
    // void entries are excluded from all buckets
  }
  const round = (n) => Math.round(n * 100) / 100;
  return Object.values(byCurrency).map((c) => ({
    currency: c.currency,
    accrued: round(c.accrued),
    verified: round(c.verified),
    paid: round(c.paid),
  }));
}

// @GET /me — agent profile + stats + latest ledger entries.
const getMe = asyncHandler(async (req, res) => {
  const consultant = await Consultant.findOne({ userId: req.user._id });
  if (!consultant) {
    res.status(404);
    throw new Error("You are not registered as an agent");
  }

  const [byCurrency, entries] = await Promise.all([
    earningsByCurrency(consultant._id),
    CommissionEntry.find({
      kind: "consultant_share",
      consultantId: consultant._id,
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .populate("workspaceId", "name")
      .lean(),
  ]);

  const [hotelsSigned, activeHotels] = await Promise.all([
    Workspace.countDocuments({ "acquisition.consultantId": consultant._id }),
    Workspace.countDocuments({
      "acquisition.consultantId": consultant._id,
      "subscription.status": { $in: ["active", "trialing"] },
    }),
  ]);

  res.json({
    success: true,
    consultant: publicConsultant(consultant),
    program: { rate: agentProgram.rate, months: agentProgram.months, payoutMinimum: agentProgram.payoutMinimum },
    stats: {
      hotelsSigned,
      activeHotels,
      byCurrency,
    },
    entries,
  });
});

// @PUT /me — update profile / payout details.
const updateMe = asyncHandler(async (req, res) => {
  const consultant = await Consultant.findOne({ userId: req.user._id });
  if (!consultant) {
    res.status(404);
    throw new Error("You are not registered as an agent");
  }

  const b = req.body || {};
  Object.assign(consultant, profileFields(b));
  if (b.payout && typeof b.payout === "object") consultant.payout = payoutFields(b.payout, consultant.payout || {});
  await consultant.save();

  res.json({ success: true, consultant: publicConsultant(consultant) });
});

// @GET /program — PUBLIC: the numbers the agent pages show.
const program = (req, res) =>
  res.json({
    success: true,
    rate: agentProgram.rate,
    months: agentProgram.months,
    payoutMinimum: agentProgram.payoutMinimum,
    currency: agentProgram.currency,
  });

// @GET /me/hotels — the hotels attributed to this consultant.
const myHotels = asyncHandler(async (req, res) => {
  const consultant = await Consultant.findOne({ userId: req.user._id });
  if (!consultant) {
    res.status(404);
    throw new Error("You are not registered as an agent");
  }

  const workspaces = await Workspace.find({
    "acquisition.consultantId": consultant._id,
  })
    .select("name acquisition.attributedAt subscription.plan subscription.status")
    .sort({ "acquisition.attributedAt": -1 })
    .lean();

  const Property = require("../models/Property");
  const ids = workspaces.map((w) => w._id);
  const [props, shares] = await Promise.all([
    Property.find({ workspaceId: { $in: ids } }).select("workspaceId name city country").lean(),
    CommissionEntry.aggregate([
      { $match: { kind: "consultant_share", consultantId: consultant._id, status: { $ne: "void" } } },
      { $group: { _id: "$workspaceId", total: { $sum: "$amount" } } },
    ]),
  ]);
  const propBy = new Map(props.map((p) => [String(p.workspaceId), p]));
  const shareBy = new Map(shares.map((x) => [String(x._id), Math.round(x.total * 100) / 100]));
  const hotels = workspaces.map((w) => {
    const p = propBy.get(String(w._id));
    return {
      id: w._id,
      name: p?.name || w.name,
      city: [p?.city, p?.country].filter(Boolean).join(", "),
      attributedAt: w.acquisition?.attributedAt || null,
      plan: w.subscription?.plan || "free",
      status: w.subscription?.status || null,
      commission: shareBy.get(String(w._id)) || 0,
    };
  });

  res.json({ success: true, hotels, total: hotels.length });
});

// @POST /attribute — hotel owner enters an agent's referral code.
const attribute = asyncHandler(async (req, res) => {
  const code = normalizeCode(req.body?.code);
  if (!code) {
    res.status(400);
    throw new Error("Agent code is required");
  }

  const consultant = await Consultant.findOne({ code, status: "approved" });
  if (!consultant) {
    res.status(404);
    throw new Error("Invalid agent code");
  }

  const workspace = req.workspace;
  if (workspace.acquisition?.consultantId) {
    res.status(400);
    throw new Error("This workspace is already attributed to an agent");
  }

  workspace.acquisition = {
    consultantId: consultant._id,
    consultantCode: consultant.code,
    attributedAt: new Date(),
  };
  await workspace.save();

  await Consultant.updateOne(
    { _id: consultant._id },
    { $inc: { "totals.hotelsSigned": 1 } },
  );

  logger.info(
    `[agent] attributed ws=${workspace._id} code=${consultant.code}`,
  );
  res.json({ success: true, acquisition: workspace.acquisition });
});

module.exports = {
  validateCode,
  signup,
  apply,
  getMe,
  updateMe,
  myHotels,
  attribute,
  program,
};
