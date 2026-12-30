import { canonicalUrl, SITE_ORIGIN } from "./policy.mjs";

/** JSON-LD script text: prevent closing the script element through dynamic data. */
export function serializeJsonLd(data) {
  return JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (char) =>
    `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

/**
 * Ticketing owns the live gate and offer projection. The preview bypasses approval
 * checks and must never publish an Offer, even on a production deployment.
 */
export function eligibleEventOffers({ lane, phase, passed, preview, launchAt, now }, offers) {
  const launch = Date.parse(launchAt);
  if (lane !== "production" || phase !== "open" || !passed || preview ||
    !Number.isFinite(launch) || !Number.isFinite(now) || now < launch) return [];
  return offers.filter((offer) =>
    offer.status === "available" && Number.isSafeInteger(offer.priceCents) && offer.priceCents > 0
  ).map(({ category, priceCents }) => ({ category, priceCents }));
}

export function eventJsonLd({ event, description, site, offers = [] }) {
  const url = canonicalUrl(event.path);
  return {
    "@context": "https://schema.org",
    "@type": "Event",
    "@id": `${url}#event`,
    name: event.name,
    description,
    startDate: event.dateISO,
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    eventStatus: "https://schema.org/EventScheduled",
    url,
    image: [canonicalUrl(site.shareImage)],
    location: {
      "@type": "Place",
      name: event.venue,
      address: {
        "@type": "PostalAddress",
        addressLocality: event.locality,
        addressRegion: event.region,
        addressCountry: "US",
      },
    },
    organizer: {
      "@type": "Organization",
      name: site.name,
      url: SITE_ORIGIN,
    },
    ...(site.partner ? { contributor: { "@type": "Organization", name: site.partner } } : {}),
    ...(offers.length ? {
      offers: offers.map(({ name, priceCents }) => ({
        "@type": "Offer",
        name,
        url: canonicalUrl("/tickets"),
        price: (priceCents / 100).toFixed(2),
        priceCurrency: "USD",
        availability: "https://schema.org/InStock",
      })),
    } : {}),
  };
}
