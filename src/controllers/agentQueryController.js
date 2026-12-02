/**
 * agentQueryController — agents contact the Botlify team; the team answers.
 *
 * Agent (logged in, has an agent profile, any status):
 *   GET  /api/consultants/me/queries            → their threads
 *   POST /api/consultants/me/queries            { category, subject, message }
 *   POST /api/consultants/me/queries/:id/reply  { message }
 * Admin (/api/admin, requireAdmin):
 *   GET  /api/admin/agent-queries?status=open
 *   POST /api/admin/agent-queries/:id/reply     { message }  → emails the agent
 *   POST /api/admin/agent-queries/:id/status    { status: "open"|"closed" }
 */
const asyncHandler = require("express-async-handler");
const AgentQuery = require("../models/AgentQuery");
const Consultant = require("../models/Consultant");
const User = require("../models/User");
const logger = require("../utils/logger");

const CATEGORIES = ["question", "problem", "payout", "hotel", "other"];
const clean = (v, max) => String(v ?? "").trim().slice(0, max);
const esc = (s) => String(s || "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);
const APP_URL = () => process.env.CLIENT_URL || "https://www.botlify.site";

async function myAgent(req, res) {
  const consultant = await Consultant.findOne({ userId: req.user._id }).select("_id fullName");
  if (!consultant) {
    res.status(404);
    throw new Error("You are not registered as an agent");
  }
  return consultant;
}

function email(to, subject, html) {
  if (!to) return;
  require("../services/emailService")
    .sendEmail({ to, subject, html })
    .catch((e) => logger.warn("[agent-query] email failed", { err: e.message }));
}

// ── Agent side ──────────────────────────────────────────────────────────────

const listMine = asyncHandler(async (req, res) => {
  const c = await myAgent(req, res);
  const queries = await AgentQuery.find({ consultantId: c._id }).sort({ lastMessageAt: -1 }).limit(100).lean();
  res.json({ success: true, queries });
});

const create = asyncHandler(async (req, res) => {
  const c = await myAgent(req, res);
  const subject = clean(req.body?.subject, 200);
  const message = clean(req.body?.message, 5000);
  const category = CATEGORIES.includes(req.body?.category) ? req.body.category : "question";
  if (subject.length < 3 || message.length < 5) {
    res.status(400);
    throw new Error("Add a short subject and describe your question.");
  }
  const open = await AgentQuery.countDocuments({ consultantId: c._id, status: { $ne: "closed" } });
  if (open >= 20) {
    res.status(429);
    throw new Error("You have many open requests. Reply in an existing one, or wait for our answer.");
  }
  const q = await AgentQuery.create({
    consultantId: c._id,
    userId: req.user._id,
    category,
    subject,
    messages: [{ from: "agent", body: message, by: c.fullName || req.user.name || "" }],
    lastFrom: "agent",
  });
  email(
    process.env.ADMIN_NOTIFY_EMAIL,
    `Agent ${category}: ${subject}`,
    `<p><b>${esc(c.fullName)}</b> (${esc(req.user.email)}) wrote:</p><p style="white-space:pre-wrap">${esc(message)}</p><p>Answer in Admin → Agent help.</p>`,
  );
  res.status(201).json({ success: true, query: q });
});

const replyMine = asyncHandler(async (req, res) => {
  const c = await myAgent(req, res);
  const message = clean(req.body?.message, 5000);
  if (!message) {
    res.status(400);
    throw new Error("Write a message first.");
  }
  const q = await AgentQuery.findOne({ _id: req.params.id, consultantId: c._id });
  if (!q) {
    res.status(404);
    throw new Error("Request not found");
  }
  q.messages.push({ from: "agent", body: message, by: c.fullName || "" });
  q.status = "open";
  q.lastFrom = "agent";
  q.lastMessageAt = new Date();
  await q.save();
  email(
    process.env.ADMIN_NOTIFY_EMAIL,
    `Agent reply: ${q.subject}`,
    `<p><b>${esc(c.fullName)}</b> replied:</p><p style="white-space:pre-wrap">${esc(message)}</p><p>Answer in Admin → Agent help.</p>`,
  );
  res.json({ success: true, query: q });
});

// ── Admin side ──────────────────────────────────────────────────────────────

const adminList = asyncHandler(async (req, res) => {
  const filter = {};
  if (["open", "answered", "closed"].includes(req.query.status)) filter.status = req.query.status;
  const queries = await AgentQuery.find(filter)
    .sort({ lastMessageAt: -1 })
    .limit(300)
    .populate("consultantId", "fullName code country city phone status")
    .populate("userId", "email name")
    .lean();
  const counts = Object.fromEntries(
    (await AgentQuery.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }])).map((r) => [r._id, r.n]),
  );
  res.json({ success: true, queries, counts });
});

const adminReply = asyncHandler(async (req, res) => {
  const message = clean(req.body?.message, 5000);
  if (!message) {
    res.status(400);
    throw new Error("Write a reply first.");
  }
  const q = await AgentQuery.findById(req.params.id);
  if (!q) {
    res.status(404);
    throw new Error("Request not found");
  }
  q.messages.push({ from: "admin", body: message, by: req.admin?.email || "Botlify team" });
  q.status = "answered";
  q.lastFrom = "admin";
  q.lastMessageAt = new Date();
  await q.save();
  const user = await User.findById(q.userId).select("email name").lean();
  email(
    user?.email,
    `Re: ${q.subject}`,
    `<p>Hi ${esc(user?.name || "there")},</p><p>The Botlify team answered your request <b>${esc(q.subject)}</b>:</p>
     <p style="white-space:pre-wrap">${esc(message)}</p>
     <p><a href="${APP_URL()}/agent/help">Open it in your agent dashboard</a> to reply.</p>`,
  );
  res.json({ success: true, query: q });
});

const adminStatus = asyncHandler(async (req, res) => {
  const status = req.body?.status;
  if (!["open", "closed"].includes(status)) {
    res.status(400);
    throw new Error("status must be open or closed");
  }
  const q = await AgentQuery.findByIdAndUpdate(req.params.id, { status }, { new: true });
  if (!q) {
    res.status(404);
    throw new Error("Request not found");
  }
  res.json({ success: true, query: q });
});

module.exports = { listMine, create, replyMine, adminList, adminReply, adminStatus };
