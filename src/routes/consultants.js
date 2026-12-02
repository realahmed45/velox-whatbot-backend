// Consultant (marketer) routes — mounted at /api/consultants (see server.js).
const express = require("express");
const router = express.Router();
const {
  protect,
  requireWorkspace,
  requireOwner,
} = require("../middleware/auth");
const { registerLimiter } = require("../middleware/enhancedRateLimiter");
const { verifyTurnstile } = require("../middleware/turnstile");
const {
  validateCode,
  signup,
  apply,
  getMe,
  updateMe,
  myHotels,
  attribute,
  program,
} = require("../controllers/consultantController");
const agentQueries = require("../controllers/agentQueryController");

// Public — referral-code check at hotel onboarding (no auth).
router.get("/validate/:code", validateCode);
// Public — the program's numbers (rate, months, payout minimum).
router.get("/program", program);

// Public — free agent signup (account + agent profile + unique code).
router.post("/signup", registerLimiter, verifyTurnstile, signup);

// Consultant self-service (any logged-in user).
router.post("/apply", protect, apply);
router.get("/me", protect, getMe);
router.put("/me", protect, updateMe);
router.patch("/me", protect, updateMe);
router.get("/me/hotels", protect, myHotels);

// Agent help: questions / problems for the Botlify team (answered in /admin).
router.get("/me/queries", protect, agentQueries.listMine);
router.post("/me/queries", protect, agentQueries.create);
router.post("/me/queries/:id/reply", protect, agentQueries.replyMine);

// Hotel owner attributes their workspace to a consultant's code.
router.post("/attribute", protect, requireWorkspace, requireOwner, attribute);

module.exports = router;
