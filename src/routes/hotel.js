const express = require("express");
const router = express.Router();
const {
  protect,
  requireWorkspace,
  requireOwner,
  requirePermission,
} = require("../middleware/auth");
const {
  listProperties,
  createProperty,
  updateProperty,
  listChannexProperties,
  importChannexProperty,
  listBeds24Properties,
  importBeds24Property,
  listZodomusChannels,
  connectZodomusChannel,
  wubookStatus,
  importWubookProperty,
  listWubookSites,
  getChannelCatalog,
  getRoomRates,
  setRoomRates,
  startWubookSite,
  checkWubookSites,
  getEmailRelay,
  getConnection,
  refreshConnection,
  importByConnection,
  listRoomTypes,
  createRoomType,
  updateRoomType,
  roomAvailability,
  checkRange,
  listBookings,
  createManualBooking,
  updateBookingStatus,
} = require("../controllers/hotelController");

router.use(protect);
router.use(requireWorkspace);

// Properties
router.get("/properties", listProperties);
router.post("/properties", requireOwner, createProperty);
router.put("/properties/:id", requireOwner, updateProperty);

// Channex (OTA) connect/import
router.get("/channex/properties", requireOwner, listChannexProperties);
router.post("/channex/import", requireOwner, importChannexProperty);

// Beds24 (OTA) connect/import — the alternative channel manager
// (No hotel-side Beds24 routes: all hotels share ONE Beds24 account, so a
// hotel must never list or pick properties. Admins link them: /admin/beds24.)

// WuBook (WooDoo) — the channel manager: import rooms + linked booking sites
router.get("/wubook/status", wubookStatus);
router.post("/wubook/import", requireOwner, importWubookProperty);
// Zero-touch site onboarding: hotel enters its site's hotel ID, we do the rest.
router.get("/wubook/sites", listWubookSites);
router.get("/channels/catalog", getChannelCatalog);
router.post("/wubook/sites", requireOwner, startWubookSite);
router.post("/wubook/sites/check", requireOwner, checkWubookSites);
// Expedia / Trip.com guest messages via email relay: the hotel's address.
router.get("/email-relay", getEmailRelay);

// Zodomus (OTA): per-OTA connect, rooms mapped on connect
router.get("/zodomus/channels", requireOwner, listZodomusChannels);
router.post("/zodomus/connect", requireOwner, connectZodomusChannel);

// Connection state machine — provider-agnostic. `connection` is readable by
// any team member (the status card appears on Today); changing it is owner-only.
router.get("/connection", getConnection);
router.post("/connection/refresh", requireOwner, refreshConnection);
router.post("/connection/import", requireOwner, importByConnection);

// Rooms
router.get("/properties/:id/rooms", listRoomTypes);
router.post("/properties/:id/rooms", requireOwner, createRoomType);
router.put("/rooms/:roomId", requireOwner, updateRoomType);
// What the booking sites sell per night, and changing it (price, min stay, stop-sell).
router.get("/rooms/:roomId/rates", requirePermission("calendar"), getRoomRates);
router.post("/rooms/:roomId/rates", requireOwner, setRoomRates);

// Availability
router.get(
  "/rooms/:roomId/availability",
  requirePermission("calendar"),
  roomAvailability,
);
router.get("/rooms/:roomId/check", requirePermission("calendar"), checkRange);

// Bookings
router.get("/bookings", requirePermission("bookings"), listBookings);
router.post("/bookings", requirePermission("bookings"), createManualBooking);
router.patch(
  "/bookings/:id/status",
  requirePermission("bookings"),
  updateBookingStatus,
);

module.exports = router;
