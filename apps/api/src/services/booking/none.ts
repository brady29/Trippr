import type { BookingProvider } from "./provider";

/** No booking provider (BOOKING_PROVIDER=none, the default): nothing to book, so the web keeps the affiliate links. */
export const noBookingProvider: BookingProvider = {
  id: "none",
  name: "None",
  enabled: false,
  embeddable: false,
  async offers() {
    return [];
  },
  async createCheckout() {
    throw new Error("No booking provider is set up (BOOKING_PROVIDER=none)");
  },
  verifyWebhook() {
    return null;
  },
};
