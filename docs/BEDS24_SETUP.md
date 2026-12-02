# Botlify on Beds24: setup and first hotel

Botlify runs on ONE Beds24 account that belongs to Botlify. Every hotel is a
property inside it. Hotels only ever see Botlify.

**Who does what**

- **Beds24** holds the rooms, prices and availability, talks to the booking
  sites, and stops double bookings between them.
- **Botlify** mirrors every booking onto its calendar, lets the hotel set
  prices / minimum stay / closed dates (written straight to Beds24), and runs
  the AI and guest messages (Booking.com and Airbnb).
- A booking made inside Botlify (AI or staff) is created in Beds24 after a live
  availability check. Botlify never overwrites Beds24 room counts.

## 1. Render environment (backend service)

| Variable | Value |
|---|---|
| `BEDS24_INVITE_CODE` | From Beds24: Settings → Marketplace → API → generate invite code. Valid 24 hours, single use. |
| `BEDS24_REFRESH_TOKEN` | Leave empty for the first deploy. The log prints the refresh token after the invite code is exchanged; paste it here and delete `BEDS24_INVITE_CODE`. |
| `BEDS24_WEBHOOK_TOKEN` | Any long random string (40+ characters). |
| `API_PUBLIC_URL` | The backend's public URL, e.g. `https://velox-whatbot-backend.onrender.com` |
| `ADMIN_NOTIFY_EMAIL` | Where "connect this hotel / this site" emails go. |
| `GEMINI_API_KEY` | The AI. |
| `BREVO_API_KEY` | Emails. |
| `CREEM_API_KEY` | LIVE key (see section 4). |
| `CREEM_WEBHOOK_SECRET` | From the live webhook (see section 4). |
| `CREEM_PRODUCT_*` (7 ids) | Live product ids (see section 4). |

Do NOT set `WUBOOK_TOKEN`: Botlify switches to Beds24 mode when Beds24 is
configured and WuBook is not.

Invite code scopes to tick in Beds24 (allow read AND write where offered):
bookings, bookings-personal, bookings-financial, inventory, properties,
channels. Guest messages are part of the bookings scope.

After deploying, read the `[readiness]` lines in the Render log: they list
exactly what is missing.

## 2. Beds24 account

1. Create the account at beds24.com (channel-management-only plan).
2. Ask Beds24 support to enable **booking webhooks** for each property, with the
   URL shown in Botlify Admin → Channels (it looks like
   `https://<backend>/api/beds24/webhook?token=<BEDS24_WEBHOOK_TOKEN>`).
   Without it bookings still arrive, by a check every 2 minutes.

## 3. Onboarding a hotel

1. The hotel signs up in Botlify, picks a plan, enters its name and location
   and picks its booking sites. It does NOT enter rooms.
2. You get an email. In Beds24, create the property: rooms with the true number
   of units, and prices for at least the next 12 months.
   **Prices and availability in Beds24 replace what is on the booking site the
   moment a site is connected, so they must be right first.**
3. Connect the sites in Beds24 (the hotel approves Beds24 in its Booking.com /
   Expedia extranet; Airbnb needs the listing owner to log in once). Map each
   site's rooms to the Beds24 rooms.
4. Botlify Admin → Channels → Beds24 properties → choose the hotel's account →
   **Link + import**. This brings in the rooms and every current and future
   booking.
5. Botlify Admin → Channels → "Booking sites to connect": mark each site live.
   (A site also turns live by itself when its first booking arrives.)
6. Test: make a test booking on one site and check it appears in Botlify within
   2 minutes; send a guest message on Booking.com or Airbnb and check the AI
   answers; cancel the booking and check the room is free again.

"Resync now" in the same admin table re-reads rooms and bookings at any time.

## 4. Creem: live payments

Botlify uses Creem's live API unless the key starts with `creem_test_`.

In the Creem dashboard, with **Test mode switched OFF**:

1. Create 7 products (all in USD):

   | Product | Price | Billing | Trial | Render variable |
   |---|---|---|---|---|
   | Botlify Starter | $49 | Monthly | 3 days | `CREEM_PRODUCT_STARTER_MONTHLY` |
   | Botlify Starter (yearly) | $490 | Yearly | 3 days | `CREEM_PRODUCT_STARTER_ANNUAL` |
   | Botlify Pro | $89 | Monthly | 3 days | `CREEM_PRODUCT_PRO_MONTHLY` |
   | Botlify Pro (yearly) | $890 | Yearly | 3 days | `CREEM_PRODUCT_PRO_ANNUAL` |
   | Botlify Business | $139 | Monthly | 3 days | `CREEM_PRODUCT_BUSINESS_MONTHLY` |
   | Botlify Business (yearly) | $1,390 | Yearly | 3 days | `CREEM_PRODUCT_BUSINESS_ANNUAL` |
   | Extra booking site | $10 | Monthly | none | `CREEM_PRODUCT_EXTRA_CHANNEL` |

   Copy each product's id (`prod_…`) into its Render variable.
2. Developers → API keys → create a live key → `CREEM_API_KEY`.
3. Developers → Webhooks → add
   `https://<backend>/api/billing/creem/webhook`, all subscription and checkout
   events → copy the signing secret → `CREEM_WEBHOOK_SECRET`.
4. Remove `CREEM_ENV` from Render if it is set to `test`.
5. Creem must have approved the store for live payments (payout details and
   verification complete), or live checkouts are refused.

Never mix modes: a live key only works with live product ids.

## 5. Plans and booking sites

Sites offered are the six that work in both Beds24 and Nobeds, so hotels keep
them if Botlify moves to Nobeds: Booking.com, Airbnb, Expedia, Trip.com, Agoda,
Hostelworld (`src/config/otaCatalog.js`).

| Plan | Rooms | Booking sites | Logins |
|---|---|---|---|
| Starter $49 | 10 | 2 | 1 |
| Pro $89 | 30 | 5 | 3 |
| Business $139 | 60 | all 6 | unlimited |

Each site beyond the plan's count is $10/month.

Beds24 charges Botlify per room and per site link, so check the cost of a hotel
before signing it (about €54/month for 20 rooms on 3 sites).
