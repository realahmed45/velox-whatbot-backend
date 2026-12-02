/**
 * Beds24 end-to-end, with Beds24's API faked in memory (it behaves like the
 * real V2 API: cancelled bookings are hidden unless asked for, room counts are
 * Beds24's own, POST /bookings creates and cancels). Everything else is the
 * real code.
 *
 * The rule under test: Beds24 is the ONE holder of inventory. Botlify mirrors
 * its bookings and creates its own bookings IN Beds24 after a live check, so a
 * room can never be sold twice.
 *
 * Run: node scripts/testBeds24.js
 */
require("dotenv").config();
process.env.BEDS24_REFRESH_TOKEN = "test-refresh";
process.env.BEDS24_WEBHOOK_TOKEN = "hook-secret";
delete process.env.BEDS24_INVITE_CODE;
delete process.env.ADMIN_NOTIFY_EMAIL;
delete process.env.BREVO_API_KEY;
const mongoose = require("mongoose");
const axios = require("axios");
let pass = 0, fail = 0;
const ok = (c, l, x) => { if (c) { pass++; console.log("  PASS  " + l); } else { fail++; console.log("  FAIL  " + l + (x !== undefined ? `  (${JSON.stringify(x).slice(0, 300)})` : "")); } };

// ── Fake Beds24 ─────────────────────────────────────────────────────────────
const PROP = 7001 + Math.floor(Math.random() * 100000);
const R_DELUXE = PROP * 10 + 1, R_SUITE = PROP * 10 + 2, R_NEW = PROP * 10 + 3;
const day = (n) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) + n * 86400000).toISOString().slice(0, 10);
const fake = {
  down: false,
  calls: [],
  nextId: 900001 + Math.floor(Math.random() * 100000),
  rooms: [
    { id: R_DELUXE, name: "Deluxe", qty: 3, maxPeople: 2 },
    { id: R_SUITE, name: "Suite", qty: 1, maxPeople: 4 },
  ],
  bookings: [],
  messages: [],
  cal: {},
};
const DEFAULT_STATUS = ["confirmed", "request", "new", "black", "inquiry"]; // Beds24 hides cancelled by default
const holds = (b) => ["confirmed", "request", "new", "black"].includes(b.status);
const numAvail = (roomId, date) => {
  const room = fake.rooms.find((r) => r.id === roomId);
  const used = fake.bookings.filter((b) => b.roomId === roomId && holds(b) && b.arrival <= date && b.departure > date).reduce((n, b) => n + (b.roomQty || 1), 0);
  return room.qty - used;
};
const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
function handle(method, url, { params = {}, data } = {}) {
  fake.calls.push({ method, url, params, data });
  if (fake.down) throw Object.assign(new Error("ECONNRESET"), { response: undefined });
  if (url === "/authentication/token") return { token: "access", expiresIn: 86400 };
  if (url === "/properties") {
    return { success: true, data: [{ id: PROP, name: "Test Beds24 Hotel", city: "Lisbon", country: "PT", currency: "EUR", timeZone: "Europe/Lisbon", roomTypes: fake.rooms }] };
  }
  if (url === "/bookings" && method === "get") {
    const statuses = arr(params.status).length ? arr(params.status) : DEFAULT_STATUS;
    let rows = fake.bookings.filter((b) => statuses.includes(b.status));
    if (arr(params.id).length) rows = rows.filter((b) => arr(params.id).map(Number).includes(b.id));
    if (params.propertyId) rows = rows.filter((b) => b.propertyId === Number(params.propertyId));
    if (params.modifiedFrom) rows = rows.filter((b) => b.modifiedTime >= params.modifiedFrom);
    if (params.departureFrom) rows = rows.filter((b) => b.departure >= params.departureFrom);
    const page = Number(params.page || 1), size = 2; // tiny pages to exercise paging
    return { success: true, data: rows.slice((page - 1) * size, page * size), pages: { nextPageExists: rows.length > page * size } };
  }
  if (url === "/bookings" && method === "post") {
    return data.map((item) => {
      if (item.id) {
        const b = fake.bookings.find((x) => x.id === item.id);
        if (!b) return { success: false, errors: [{ message: "not found" }] };
        Object.assign(b, item, { modifiedTime: new Date().toISOString().slice(0, 19) });
        return { success: true, modified: { id: b.id } };
      }
      const b = { id: fake.nextId++, propertyId: PROP, channel: "direct", modifiedTime: new Date().toISOString().slice(0, 19), ...item };
      fake.bookings.push(b);
      return { success: true, new: { id: b.id } };
    });
  }
  if (url === "/inventory/rooms/calendar" && method === "get") {
    const roomId = Number(params.roomId);
    const calendar = [];
    for (let d = params.startDate; d <= params.endDate; d = new Date(new Date(d + "T00:00:00Z").getTime() + 86400000).toISOString().slice(0, 10)) {
      const set = (fake.cal[roomId] || {})[d] || {};
      calendar.push({ from: d, to: d, numAvail: set.override === "blackout" ? 0 : numAvail(roomId, d), ...(params.includePrices ? { price1: set.price1 ?? null } : {}), ...(params.includeMinStay ? { minStay: set.minStay ?? null } : {}), ...(params.includeOverride ? { override: set.override || "none" } : {}) });
    }
    return { success: true, data: [{ roomId, calendar }] };
  }
  if (url === "/inventory/rooms/calendar" && method === "post") {
    return data.map((item) => {
      for (const c of item.calendar) {
        for (let d = c.from; d <= c.to; d = new Date(new Date(d + "T00:00:00Z").getTime() + 86400000).toISOString().slice(0, 10)) {
          fake.cal[item.roomId] = fake.cal[item.roomId] || {};
          const { from, to, ...fields } = c;
          fake.cal[item.roomId][d] = { ...(fake.cal[item.roomId][d] || {}), ...fields };
        }
      }
      return { success: true };
    });
  }
  if (url === "/bookings/messages" && method === "get") {
    let rows = fake.messages;
    if (arr(params.bookingId).length) rows = rows.filter((m) => arr(params.bookingId).map(Number).includes(m.bookingId));
    return { success: true, data: rows, pages: { nextPageExists: false } };
  }
  if (url === "/bookings/messages" && method === "post") {
    return data.map((m) => { const row = { id: fake.nextId++, source: "host", time: new Date().toISOString(), ...m }; fake.messages.push(row); return { success: true, new: { id: row.id } }; });
  }
  throw new Error("fake Beds24: unhandled " + method + " " + url);
}
axios.create = () => ({
  get: async (url, cfg = {}) => ({ data: handle("get", url, cfg) }),
  request: async ({ method, url, params, data }) => ({ data: handle(String(method).toLowerCase(), url, { params, data }) }),
});
const ota = (extra) => {
  const b = { id: fake.nextId++, propertyId: PROP, status: "confirmed", roomQty: 1, numAdult: 2, numChild: 0, price: 200, modifiedTime: new Date().toISOString().slice(0, 19), firstName: "Guest", lastName: String(fake.nextId), ...extra };
  fake.bookings.push(b);
  return b;
};
const wrote = (re) => fake.calls.filter((c) => c.method === "post" && re.test(c.url));

(async () => {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
  const Workspace = require("../src/models/Workspace");
  const Property = require("../src/models/Property");
  const RoomType = require("../src/models/RoomType");
  const HotelBooking = require("../src/models/HotelBooking");
  const beds24 = require("../src/services/channels/beds24Service");
  const bookings = require("../src/services/hotel/bookingService");
  const { getAvailableUnits } = require("../src/services/hotel/availability");

  let ws;
  try {
    ws = await Workspace.create({ name: "Beds24 Test " + Date.now(), owner: new mongoose.Types.ObjectId(), industry: "hospitality", subscription: { plan: "hotel_pro", status: "active" } });

    // What the hotel already has in Beds24 before joining Botlify.
    const bdc = ota({ roomId: R_DELUXE, channel: "booking", apiSource: "Booking.com", arrival: day(5), departure: day(8), roomQty: 2, firstName: "Lukas", lastName: "Meyer" });
    const exp = ota({ roomId: R_SUITE, channel: "expedia", arrival: day(10), departure: day(12) });
    const trip = ota({ roomId: R_DELUXE, channel: "trip", arrival: day(20), departure: day(22) });
    ota({ roomId: R_DELUXE, channel: "airbnb", arrival: day(5), departure: day(8), status: "cancelled" });
    ota({ roomId: R_DELUXE, channel: "airbnb", arrival: day(5), departure: day(8), status: "inquiry" });
    const block = ota({ roomId: R_SUITE, arrival: day(30), departure: day(33), status: "black", firstName: "", lastName: "" });

    console.log("\n1. Import the hotel + every booking it already has");
    const { property, roomTypes } = await beds24.importProperty(ws._id, String(PROP));
    ok(property.channel.provider === "beds24" && roomTypes.length === 2, "property + 2 room types imported");
    const deluxe = roomTypes.find((r) => r.name === "Deluxe"), suite = roomTypes.find((r) => r.name === "Suite");
    await RoomType.updateMany({ propertyId: property._id }, { $set: { baseRate: 100, active: true } });
    ok(deluxe.unitsCount === 3 && suite.unitsCount === 1, "room counts match Beds24");
    const bf = await beds24.backfillBookings(String(PROP));
    ok(bf.scanned === 6 && bf.failed === 0, "backfill read all 6 bookings across pages (cancelled + inquiry included)", bf);
    const local = (id) => HotelBooking.findOne({ otaReservationId: `beds24:${id}` }).lean();
    const b1 = await local(bdc.id);
    ok(b1 && b1.source === "booking_com" && b1.unitsBooked === 2 && b1.guestName === "Lukas Meyer", "Booking.com booking: right site, 2 rooms held", b1 && { s: b1.source, u: b1.unitsBooked });
    ok((await local(exp.id))?.source === "expedia" && (await local(trip.id))?.source === "trip_com", "Expedia and Trip.com bookings filed under their own site");
    ok((await local(block.id))?.status === "confirmed", "owner block in Beds24 blocks the room in Botlify");
    ok((await HotelBooking.countDocuments({ propertyId: property._id, status: "confirmed" })) === 4, "inquiry ignored, cancelled not holding a room");
    let av = await getAvailableUnits(deluxe, day(5), day(8));
    ok(av.available === 1 && av.available === numAvail(R_DELUXE, day(5)), "Botlify's free rooms = Beds24's free rooms (1 of 3)", av);

    console.log("\n2. New OTA booking by webhook");
    ok(beds24.verifyWebhookToken("hook-secret") && !beds24.verifyWebhookToken("wrong"), "webhook token checked");
    const air = ota({ roomId: R_DELUXE, channel: "airbnb", apiSource: "Airbnb.com", arrival: day(5), departure: day(7), firstName: "Maya", lastName: "Chen" });
    await beds24.handleBookingEvent({ booking: air, messages: [] });
    ok((await local(air.id))?.source === "airbnb", "Airbnb booking arrives");
    await beds24.handleBookingEvent({ booking: air });
    ok((await HotelBooking.countDocuments({ otaReservationId: `beds24:${air.id}` })) === 1, "same booking delivered twice = one booking");
    av = await getAvailableUnits(deluxe, day(5), day(7));
    ok(av.available === 0, "Deluxe now full for those nights", av);

    console.log("\n3. Change and cancellation picked up by the poll");
    Object.assign(air, { departure: day(6), modifiedTime: new Date().toISOString().slice(0, 19) });
    Object.assign(exp, { status: "cancelled", modifiedTime: new Date().toISOString().slice(0, 19) });
    fake.calls.length = 0;
    const polled = await beds24.pollBookings({ sinceMinutes: 10 });
    const q = fake.calls.find((c) => c.url === "/bookings" && c.method === "get");
    ok(arr(q.params.status).includes("cancelled") && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(q.params.modifiedFrom), "poll asks for cancelled bookings, in Beds24's date format", q.params);
    ok(polled.ok && (await local(exp.id)).status === "cancelled", "cancellation frees the room in Botlify");
    ok(new Date((await local(air.id)).checkOut).toISOString().slice(0, 10) === day(6), "date change applied in place");
    ok(wrote(/calendar/).length === 0, "nothing written back to Beds24 room counts");

    console.log("\n4. Booking made in Botlify (AI / staff)");
    fake.calls.length = 0;
    let r = await bookings.createBooking({ workspace: ws, propertyId: property._id, roomTypeId: deluxe._id, checkIn: day(40), checkOut: day(42), guestName: "Ana Silva", guestEmail: "ana@example.com", source: "manual" });
    ok(r.ok && /^beds24:\d+$/.test(r.booking.otaReservationId || ""), "created in Beds24 first, id kept", r.reason);
    const mine = fake.bookings.find((b) => `beds24:${b.id}` === r.booking.otaReservationId);
    ok(mine && mine.arrival === day(40) && mine.departure === day(42) && mine.roomQty === 1 && mine.firstName === "Ana", "Beds24 booking has the right room, dates and guest", mine);
    ok(wrote(/calendar/).length === 0, "room counts never overwritten (Beds24 lowers its own)");
    await beds24.pollBookings({ sinceMinutes: 10 });
    const echo = await HotelBooking.find({ otaReservationId: r.booking.otaReservationId }).lean();
    ok(echo.length === 1 && echo[0].source === "manual" && echo[0].guestName === "Ana Silva", "Beds24 echoing it back does not duplicate or relabel it");

    console.log("\n5. No double booking");
    // The last Suite night is sold on an OTA; that booking has NOT reached Botlify yet.
    const racing = ota({ roomId: R_SUITE, channel: "booking", arrival: day(50), departure: day(52) });
    ok((await getAvailableUnits(suite, day(50), day(52))).available === 1, "Botlify still thinks the Suite is free (booking not ingested yet)");
    const before = await HotelBooking.countDocuments({ propertyId: property._id });
    r = await bookings.createBooking({ workspace: ws, propertyId: property._id, roomTypeId: suite._id, checkIn: day(50), checkOut: day(52), guestName: "Too Late", source: "manual" });
    ok(!r.ok && r.reason === "no_availability", "Botlify booking refused: Beds24 says the room is gone", r);
    ok((await HotelBooking.countDocuments({ propertyId: property._id })) === before && fake.bookings.filter((b) => b.roomId === R_SUITE && holds(b) && b.arrival === day(50)).length === 1, "nothing created on either side");
    fake.down = true;
    r = await bookings.createBooking({ workspace: ws, propertyId: property._id, roomTypeId: deluxe._id, checkIn: day(60), checkOut: day(61), guestName: "Offline", source: "manual" });
    fake.down = false;
    ok(!r.ok && r.reason === "channel_unreachable" && (await HotelBooking.countDocuments({ propertyId: property._id })) === before, "Beds24 unreachable → no booking is confirmed", r);
    r = await bookings.createBooking({ workspace: ws, propertyId: property._id, roomTypeId: deluxe._id, checkIn: day(60), checkOut: day(61), guestName: "Three Rooms", unitsBooked: 4, source: "manual" });
    ok(!r.ok, "can't book 4 rooms when the type has 3");
    await beds24.ingestBooking(racing);

    console.log("\n6. Cancelling a Botlify booking frees it in Beds24");
    const own = await HotelBooking.findOne({ guestName: "Ana Silva", propertyId: property._id });
    await bookings.cancelBooking(own._id, { reason: "test", workspaceId: ws._id });
    ok(fake.bookings.find((b) => `beds24:${b.id}` === own.otaReservationId).status === "cancelled", "cancelled in Beds24 too");
    ok(numAvail(R_DELUXE, day(40)) === 3, "room is sellable again on the OTAs");

    console.log("\n7. Room added in Beds24 after the import");
    fake.rooms.push({ id: R_NEW, name: "Family Room", qty: 2, maxPeople: 5 });
    const fam = ota({ roomId: R_NEW, channel: "booking", arrival: day(15), departure: day(17) });
    let ing = await beds24.ingestBooking(fam);
    ok(ing.ok && (await RoomType.exists({ beds24RoomId: String(R_NEW) })), "room list refreshed, booking placed in the right room");
    const ghost = ota({ roomId: 424242, channel: "booking", arrival: day(15), departure: day(17) });
    ing = await beds24.ingestBooking(ghost);
    const flagged = await Property.findById(property._id).lean();
    ok(!ing.ok && ing.reason === "unknown_room" && /isn't in Botlify/.test(flagged.channel.lastError || ""), "unknown room: not guessed into another room, flagged instead", ing);

    console.log("\n8. Guest messages");
    const old = new Date(Date.now() - 3 * 3600 * 1000).toISOString(), now = new Date().toISOString();
    fake.messages.push({ id: 1, bookingId: air.id, propertyId: PROP, source: "guest", message: "old question", time: old });
    fake.messages.push({ id: 2, bookingId: air.id, propertyId: PROP, source: "guest", message: "Is breakfast included?", time: now });
    fake.messages.push({ id: 3, bookingId: bdc.id, propertyId: PROP, source: "host", message: "Welcome!", time: now });
    fake.calls.length = 0;
    const msgs = await beds24.messaging.pollNew({ since: new Date(Date.now() - 30 * 60 * 1000) });
    const mq = fake.calls.find((c) => c.url === "/bookings/messages");
    ok(mq.params.maxAge === 1, "asks Beds24 for 1 DAY of messages (not seconds)", mq.params);
    ok(msgs.length === 2 && !msgs.some((m) => m.text === "old question"), "older messages dropped");
    const g = msgs.find((m) => m.sender === "guest");
    ok(g && g.ota === "airbnb" && g.threadId === String(air.id) && g.guestName === "Maya Chen" && g.providerPropertyId === String(PROP), "guest message tied to its Airbnb booking and hotel", g);
    ok(msgs.find((m) => m.text === "Welcome!").sender === "hotel", "the hotel's own message is not treated as a guest");
    const sent = await beds24.messaging.send({ bookingRef: String(air.id), text: "Yes, 7:30 to 10:30." });
    ok(sent.success && fake.messages.some((m) => m.bookingId === air.id && m.message === "Yes, 7:30 to 10:30."), "reply posted into the guest's booking thread");

    console.log("\n9. Prices, minimum stay and stop-sell");
    fake.calls.length = 0;
    await beds24.setRates(deluxe, { from: day(70), to: day(72), price: 150, minStay: 2 });
    const w = wrote(/calendar/)[0];
    ok(w && w.data[0].calendar[0].price1 === 150 && w.data[0].calendar[0].minStay === 2 && !("numAvail" in w.data[0].calendar[0]), "price + minimum stay sent, room counts untouched", w && w.data[0].calendar[0]);
    await beds24.setRates(deluxe, { from: day(71), to: day(71), closed: true });
    const days = await beds24.getRates(deluxe, day(70), day(72));
    ok(days.length === 3 && days[0].price === 150 && days[0].minStay === 2 && !days[0].closed && days[1].closed && days[1].available === 0 && days[2].available === 3, "read back per night: price, min stay, closed, rooms left", days);
    r = await bookings.createBooking({ workspace: ws, propertyId: property._id, roomTypeId: deluxe._id, checkIn: day(70), checkOut: day(73), guestName: "Closed Night", source: "manual" });
    ok(!r.ok && r.reason === "no_availability", "a closed night can't be booked from Botlify either", r);
    let threw = false;
    try { await beds24.setRates(deluxe, { from: day(70), to: day(72) }); } catch { threw = true; }
    ok(threw, "an empty change is refused");
  } catch (e) {
    fail++;
    console.log("  FAIL  crashed: " + e.stack);
  } finally {
    if (ws) {
      const props = await Property.find({ workspaceId: ws._id }).select("_id").lean();
      const ids = props.map((p) => p._id);
      await Promise.all([
        HotelBooking.deleteMany({ propertyId: { $in: ids } }),
        RoomType.deleteMany({ propertyId: { $in: ids } }),
        Property.deleteMany({ _id: { $in: ids } }),
        require("../src/models/Notification").deleteMany({ workspaceId: ws._id }),
        Workspace.deleteMany({ _id: ws._id }),
      ]).catch(() => {});
    }
    await mongoose.disconnect();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
  }
})();
