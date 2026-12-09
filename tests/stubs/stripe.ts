// Stands in for npm:stripe. These tests stop before the Edge Functions talk to
// Stripe, so creating a client is a mistake.
export default class Stripe {
  constructor() {
    throw new Error("Stripe is not available in these tests");
  }
}
