const mongoose = require("mongoose");

/**
 * AgentQuery — a question, problem or message an agent sends to the Botlify
 * team from their dashboard (/agent/help). The team answers in /admin →
 * Agent help; the thread stays visible to both sides.
 */
const messageSchema = new mongoose.Schema(
  {
    from: { type: String, enum: ["agent", "admin"], required: true },
    body: { type: String, required: true, maxlength: 5000 },
    by: { type: String, default: "" }, // admin email or agent name
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const agentQuerySchema = new mongoose.Schema(
  {
    consultantId: { type: mongoose.Schema.Types.ObjectId, ref: "Consultant", required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    category: {
      type: String,
      enum: ["question", "problem", "payout", "hotel", "other"],
      default: "question",
    },
    subject: { type: String, required: true, maxlength: 200 },
    status: { type: String, enum: ["open", "answered", "closed"], default: "open", index: true },
    messages: [messageSchema],
    lastMessageAt: { type: Date, default: Date.now, index: true },
    // Who spoke last, so each side can see what's waiting on them.
    lastFrom: { type: String, enum: ["agent", "admin"], default: "agent" },
  },
  { timestamps: true },
);

module.exports = mongoose.model("AgentQuery", agentQuerySchema);
