const express = require("express");
const router = express.Router();
const { protect, requireWorkspace, requireOwner } = require("../middleware/auth");
const c = require("../controllers/listingController");

// "Get listed" — brand-new hotels onboarding onto Booking.com / Airbnb / Expedia / Agoda.
router.use(protect);
router.use(requireWorkspace);

router.get("/", c.getListing);
router.put("/", requireOwner, c.updateListing);
router.post("/generate", requireOwner, c.generateListing);
router.get("/pack", c.downloadPack);
router.patch("/sites/:ota", requireOwner, c.updateSite);
router.post("/assist", requireOwner, c.requestAssist);

module.exports = router;
