/**
 * managedSites — booking-site requests in "managed mode" (Beds24).
 *
 * All hotels live in the Botlify Beds24 account, so a hotel never configures a
 * channel manager itself. It picks its booking sites; each pick is queued for
 * the Botlify team (Admin → Channels), who connect it in Beds24. The hotel
 * sees the honest status and the one step that only it can do (approving the
 * provider in its own extranet).
 *
 * Requests live in property.channel.wubookOnboarding[] (the same list the plan
 * limits and the admin queue already read), with state "awaiting_team" until
 * the site is proven live.
 */
const beds24Service = require("./beds24Service");
const wubookService = require("./wubookService");
const otaCatalog = require("../../config/otaCatalog");

const managedMode = () => beds24Service.isConfigured() && !wubookService.isConfigured();

const STEPS = {
  booking_com:
    "Your step: in your Booking.com extranet, open Account → Connectivity provider, search for “Beds24”, select it and accept. Our team then finishes the connection and emails you.",
  expedia:
    "Your step: in Expedia Partner Central, open the connectivity settings and choose “Beds24” as your connectivity provider. Our team then finishes the connection and emails you.",
  airbnb:
    "Airbnb needs the listing's owner to approve the connection once (a 2-minute login). Our team will contact you to do it together.",
  trip_com: "Our team sets up Trip.com for you and will email you if anything is needed from your side.",
  agoda: "Our team sets up Agoda for you: you'll get an email with one approval step in your Agoda extranet (YCS).",
  hostelworld: "Our team sets up Hostelworld for you and will email you if anything is needed from your side.",
};

/** Queue one booking site for the team. Returns the entry the hotel sees. */
async function queueSite(property, { ota, otaHotelId }) {
  const site = otaCatalog.resolve(ota);
  if (!site) throw Object.assign(new Error("Pick a booking site from the list."), { status: 400 });
  const prev = (property.channel?.wubookOnboarding || []).find((o) => o.ota === site.key);
  if (prev?.state === "live") return prev;
  const entry = {
    ota: site.key,
    name: site.name,
    otaHotelId: String(otaHotelId || prev?.otaHotelId || "").trim().slice(0, 60) || null,
    state: "awaiting_team",
    message: STEPS[site.key] || "Our team is connecting this site for you and will email you.",
    error: null,
    updatedAt: new Date(),
  };
  property.channel = property.channel || {};
  property.channel.wubookOnboarding = [
    ...(property.channel.wubookOnboarding || []).filter((o) => o.ota !== site.key),
    entry,
  ];
  property.markModified("channel.wubookOnboarding");
  await property.save();
  return entry;
}

/** Mark requested sites live once Beds24 (or a real booking from that site) proves it. */
async function syncSites(property) {
  const list = property?.channel?.wubookOnboarding || [];
  if (!list.length) return list;
  const proven = new Set(property.channel?.connectedOtas || []);
  try {
    const HotelBooking = require("../../models/HotelBooking");
    for (const s of await HotelBooking.distinct("source", { propertyId: property._id })) proven.add(s);
  } catch {
    /* evidence from bookings is a bonus */
  }
  let changed = false;
  for (const o of list) {
    if (o.state !== "live" && proven.has(o.ota)) {
      o.state = "live";
      o.error = null;
      o.message = "Live: rooms, rates, availability and bookings are in sync.";
      o.updatedAt = new Date();
      changed = true;
    }
  }
  if (changed) {
    property.markModified("channel.wubookOnboarding");
    await property.save();
  }
  return property.channel.wubookOnboarding;
}

module.exports = { managedMode, queueSite, syncSites, STEPS };
