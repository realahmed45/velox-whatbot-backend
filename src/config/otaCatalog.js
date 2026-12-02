/**
 * otaCatalog — every booking site a hotel can search for on the Channels page.
 *
 * CORE: the four sites the plans are built around. Pro and Business include all
 * four; Starter includes two (a 3rd/4th core site is a $10/month extra channel).
 *
 * OTHER: any other booking site, worldwide, no region preferred. Each one is a
 * $10/month extra channel on every plan. They are connected by the Botlify team
 * through the channel manager (WuBook), so the site shows "Our team is
 * connecting it" until an admin marks it live (Admin → Channels).
 *
 * Hotels can also request a site that isn't listed (key "custom-<slug>").
 *
 * Keys are stable ids stored in property.channel.wubookOnboarding[].ota, so
 * never rename one. Sorted A→Z when served.
 */

const CORE = [
  { key: "booking_com", name: "Booking.com" },
  { key: "airbnb", name: "Airbnb" },
  { key: "expedia", name: "Expedia" },
  { key: "trip_com", name: "Trip.com" },
];

const OTHER = [
  ["agoda", "Agoda"],
  ["hotels_com", "Hotels.com"],
  ["vrbo", "Vrbo"],
  ["google_hotels", "Google Hotels"],
  ["tripadvisor", "Tripadvisor"],
  ["hostelworld", "Hostelworld"],
  ["hrs", "HRS"],
  ["hotelbeds", "Hotelbeds"],
  ["webbeds", "WebBeds"],
  ["despegar", "Despegar"],
  ["decolar", "Decolar"],
  ["lastminute", "lastminute.com"],
  ["edreams", "eDreams"],
  ["opodo", "Opodo"],
  ["destinia", "Destinia"],
  ["atrapalo", "Atrapalo"],
  ["holidu", "Holidu"],
  ["hometogo", "HomeToGo"],
  ["plum_guide", "Plum Guide"],
  ["traveloka", "Traveloka"],
  ["tiket", "tiket.com"],
  ["makemytrip", "MakeMyTrip"],
  ["goibibo", "Goibibo"],
  ["cleartrip", "Cleartrip"],
  ["yatra", "Yatra"],
  ["easemytrip", "EaseMyTrip"],
  ["rakuten_travel", "Rakuten Travel"],
  ["jalan", "Jalan"],
  ["yanolja", "Yanolja"],
  ["ostrovok", "Ostrovok"],
  ["emerging_travel", "Emerging Travel Group"],
  ["almosafer", "Almosafer"],
  ["wego", "Wego"],
  ["hopper", "Hopper"],
  ["priceline", "Priceline"],
  ["orbitz", "Orbitz"],
  ["travelocity", "Travelocity"],
  ["hotwire", "Hotwire"],
  ["trivago", "trivago"],
  ["kayak", "KAYAK"],
  ["szallas", "Szállás.hu"],
  ["feratel", "feratel"],
  ["bedsonline", "Bedsonline"],
  ["gta_travel", "GTA (Global Travel Automation)"],
  ["sunhotels", "Sunhotels"],
  ["jet2holidays", "Jet2holidays"],
  ["tui", "TUI"],
  ["hostelsclub", "Hostelsclub"],
  ["spain_holiday", "Spain-Holiday.com"],
  ["muchosol", "Muchosol"],
  ["holidaylettings", "Holiday Lettings"],
  ["glamping_hub", "Glamping Hub"],
  ["pitchup", "Pitchup.com"],
  ["mr_and_mrs_smith", "Mr & Mrs Smith"],
  ["designhotels", "Design Hotels"],
  ["hotelopia", "Hotelopia"],
  ["agoda_homes", "Agoda Homes"],
].map(([key, name]) => ({ key, name }));

const CORE_KEYS = new Set(CORE.map((c) => c.key));
const BY_KEY = new Map([...CORE, ...OTHER].map((c) => [c.key, c]));

const isCore = (key) => CORE_KEYS.has(key);

/** "custom-<slug>" for a site the hotel typed in that isn't listed. */
const customKey = (name) =>
  "custom-" +
  String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** Resolve { key, name, core } for a key (and an optional typed name for custom sites). */
function resolve(key, typedName) {
  const k = String(key || "").trim();
  if (BY_KEY.has(k)) return { ...BY_KEY.get(k), core: isCore(k) };
  if (k.startsWith("custom-") && k.length > 7) {
    const name = String(typedName || "").trim().slice(0, 60) || k.slice(7).replace(/-/g, " ");
    return { key: k, name, core: false, custom: true };
  }
  return null;
}

const nameOf = (key, fallback) => BY_KEY.get(key)?.name || fallback || key;

const sortByName = (a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" });

module.exports = {
  CORE,
  OTHER: [...OTHER].sort(sortByName),
  isCore,
  resolve,
  customKey,
  nameOf,
};
