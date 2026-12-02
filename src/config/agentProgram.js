/**
 * agentProgram — every number in the Botlify agent program, in one place.
 * Read by the commission ledger, the admin payout screen and the agent API.
 * The frontend mirrors these values in src/config/agentProgram.js (pages and
 * the earnings calculator); keep the two in step.
 *
 *   rate           share of what the hotel pays, per successful payment
 *   months         paid months per hotel that earn commission, counted from
 *                  the hotel's first paid month (an annual payment = 12)
 *   payoutMinimum  USD; balances below this roll over to the next month
 *   termsVersion   bump when /agents/terms changes materially
 */
const agentProgram = Object.freeze({
  rate: 0.2,
  months: 12,
  payoutMinimum: 50,
  currency: "USD",
  termsVersion: "2026-12",
});

module.exports = { agentProgram };
