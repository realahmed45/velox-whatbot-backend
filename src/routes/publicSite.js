/**
 * Public hotel websites — NO auth. Read-only: the assembled site by slug.
 */
const express = require("express");
const router = express.Router();
const { getPublicSite } = require("../controllers/websiteController");

router.get("/site/:slug", getPublicSite);

// The design (theme) chosen in /admin → Design. Public: every visitor's
// browser reads it so the whole of Botlify wears the same look.
const THEME_IDS = ["ember", "inferno", "saffron", "coral", "copper"];
router.get("/theme", async (req, res) => {
  try {
    const t = await require("../models/PlatformConfig").get("theme");
    res.set("Cache-Control", "public, max-age=60");
    res.json({ success: true, theme: THEME_IDS.includes(t) ? t : "ember" });
  } catch {
    res.json({ success: true, theme: "ember" });
  }
});

module.exports = router;
