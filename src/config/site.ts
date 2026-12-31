/**
 * Edit this file to change event facts, images, tickets, the hotel partner,
 * and contact destinations. Page layouts read from here.
 *
 * Tickets
 * - phase "updates": buttons say “Join the List” and open the ticket-release
 *   signup form. RESEND_API_KEY, RESEND_FROM_WELCOME, and RESEND_FROM_OFFICE
 *   must be set; success shows only after Resend accepts the signup email.
 * - Once online sales open at launchAt, buttons switch to “Reserve Your Place” and
 *   link to /tickets. Checkout pages keep straightforward purchase language. Sales open only after the owner approves the settings in
 *   /staff/tickets and TICKETS_SALES_APPROVED=true is set in Vercel.
 * - Prices and inventory live in src/lib/ticketing/catalog.mjs.
 *
 * Hotel
 * - Set confirmed to true only when the name and other details are approved.
 * - bookingUrl is optional. “View Hotel Details” renders only when it is set.
 * - While confirmed is false, the development server shows placeholders.
 *   The public build hides the name, photo, rate, deadline, and button.
 *
 * The Makers (/vendor-hub) and sponsorship
 * - Applications and sponsor inquiries are saved by the server into Supabase
 *   when SUPABASE_URL and SUPABASE_SECRET_KEY are set.
 * - The first owner is created with scripts/create-staff-owner.mjs after the
 *   staff migration. There is no public signup. Teams opens a sign-in window.
 *   A new team member is emailed their password from the office address.
 *   SIGNING_SECRET must be at least 32 characters on the server.
 *   Square ticket totals stay at zero until SQUARE_ACCESS_TOKEN and
 *   SQUARE_LOCATION_ID are set.
 * - When Square is configured, accepting a paid vendor creates a Square
 *   checkout link. A fee cannot be confirmed until payment is recorded.
 * - Event-day instructions live in vendorProgram.eventDay.
 * - contacts.sponsorshipUrl is an optional https inbox for sponsor inquiries.
 *
 * About page
 * - featuredExperience is the event shown on /about. Change its name, copy,
 *   image, and link when Timeless Consortium features another occasion.
 *
 * Lead décor partner
 * - leadDecorPartner drives the homepage credit and The Makers feature.
 * - Set logo.src to a local asset when The Invite’s approved mark is ready.
 * - Swap photo.src/alt/width/height for an approved work photograph; leave
 *   photo.caption blank once the real photo replaces the concept image.
 */

export type ImageSlot = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

export type Concept = {
  name: string;
  image: string;
  alt: string;
  summary: string;
};

export const site = {
  name: "Timeless Consortium",
  partner: "JahKnowsPR Firm LLC",
  url: "https://www.timelessconsortium.com",
  shareImage: "/og/reverie-ember.jpg",
  shareImageAlt:
    "Reverie & Ember, a wedding and event experience in Beaumont, Texas, on Saturday, March 20, 2027.",
  logo: {
    src: "/brand/timeless-consortium-logo.png",
    alt: "Timeless Consortium",
    width: 600,
    height: 180,
  },
  wordmark: {
    src: "/brand/reverie-ember-wordmark.png",
    width: 565,
    height: 218,
  },
  monogram: {
    src: "/brand/reverie-ember-monogram.png",
    width: 256,
    height: 256,
  },
};

export const event = {
  name: "Reverie & Ember",
  path: "/reverie-and-ember",
  tagline: "A wedding and event experience for people who care how a celebration feels.",
  kicker: "A wedding & event experience",
  dateLabel: "Saturday, March 20, 2027",
  dateISO: "2027-03-20",
  venue: "Beaumont Botanical Gardens",
  city: "Beaumont, Texas",
  locality: "Beaumont",
  region: "TX",
  placeLine: "Beaumont Botanical Gardens · Beaumont, Texas",
  /** Homepage identity line only. Midnight Central Time, New Year 2027, reveals the venue. */
  placeRevealAt: "2027-01-01T00:00:00-06:00",
  eveningTitle: "One afternoon in Beaumont.",
  eveningParagraphs: [
    "Find inspiration for your wedding or next celebration in candlelit tablescapes, sculptural florals, and the work of local event designers.",
    "Then take your seat for a runway of bridal fashion and eveningwear.",
  ],
  lede: "Reverie & Ember is a wedding and event experience at Beaumont Botanical Gardens in Beaumont, Texas, on Saturday, March 20, 2027. Timeless Consortium presents the day in partnership with JahKnowsPR Firm LLC.",
  audience:
    "The room is for engaged couples, event planners, fashion enthusiasts, creative professionals, people planning milestone celebrations, and anyone who appreciates design and a well-made gathering. You do not need to be planning a wedding to attend.",
  sequence: [
    {
      title: "Arrival",
      text: "The day begins with guests arriving together, already dressed for it. Eveningwear is part of the afternoon from the first step inside.",
    },
    {
      title: "The room",
      text: "Candlelit tablescapes, sculptural florals, and the work of local event designers set the celebration. This is wedding and event design, given a full look.",
    },
    {
      title: "The runway after dark",
      text: "Take a seat for a runway of bridal fashion and eveningwear. It is for the couple, the partygoer, and the planner watching how a look moves.",
    },
  ],
  closingHeading: "Reserve your place in the room.",
  recapPending: "Photographs and notes from the event will be gathered here after the day.",
  recap: {
    ready: false,
    intro: "",
    images: [] as ImageSlot[],
  },
  /**
   * Old Hollywood, Silk Wave, and The Ember Finale stay off the page until
   * each one has an approved image. Add image, alt, and summary together.
   */
  concepts: [
    {
      name: "Old Hollywood",
      image: "",
      alt: "",
      summary: "",
    },
    {
      name: "Silk Wave",
      image: "",
      alt: "",
      summary: "",
    },
    {
      name: "The Ember Finale",
      image: "",
      alt: "",
      summary: "",
    },
  ] as Concept[],
};

/** Guest itinerary, shown on the Reverie & Ember page. /the-evening redirects there. */
export const eveningPage = {
  path: "/reverie-and-ember#itinerary",
  navLabel: "The Day",
  title: "The Day",
  lede: "Come curious. Leave inspired.",
  intro: "Here is a glimpse into what awaits you.",
  note: "Times are approximate. Final event details will be communicated to ticket holders.",
  homeTeaserTitle: "Follow the day.",
  homeTeaser:
    "Arrival, the grand reveal, and the runway — see how the day unfolds.",
  homeTeaserLink: "View The Day",
  ctaLead: "Some invitations change everything.",
  ctaLabel: "Reserve Your Place",
  itinerary: [
    {
      time: "1:00 PM",
      title: "The Arrival",
      text: "Your experience begins on arrival. Take in the surroundings, capture a few moments, and ease into an afternoon of creativity and discovery.",
    },
    {
      time: "1:30 PM",
      title: "The Grand Reveal",
      text: "Step inside a transformed space where candlelight, artistry, and thoughtfully curated tablescapes come together. Each table tells a different story, brought to life by a different Maker.",
    },
    {
      time: "2:15 PM",
      title: "The Art of Celebration",
      text: "Discover the people behind the details. Explore culinary bites, connect with our Makers, exchange ideas, and find inspiration for life's most meaningful celebrations.",
    },
    {
      time: "3:00 PM",
      title: "The Runway",
      text: "Fashion takes center stage. Experience bridal fashion and eveningwear up close, where craftsmanship, movement, and personal expression meet.",
    },
    {
      time: "4:00 PM",
      title: "The Afterglow",
      text: "Linger a little longer. Revisit your favorite tablescape, connect with the Makers who inspired you, and begin imagining your own celebration.",
    },
  ],
  vip: {
    title: "Beyond the Ordinary",
    intro:
      "VIP admission includes the full showcase. Additional VIP offerings below are proposed and will be confirmed before they are presented as included.",
    items: [
      "Exclusive chef tasting — proposed",
      "Curated gift bag — proposed",
      "Exclusive giveaways — proposed",
    ],
  },
};

export const admissionCompare = {
  title: "General Admission and VIP",
  intro:
    "Both tickets include the showcase. VIP additions still in development are marked proposed and are not guaranteed until they are confirmed.",
  note: "Culinary bites are pending confirmation for both admissions. Proposed VIP offerings will be updated here as partnerships are secured.",
  rows: [
    { experience: "Access to the showcase", general: "Included", vip: "Included" },
    { experience: "Tablescape installations", general: "Included", vip: "Included" },
    { experience: "Meet the Makers", general: "Included", vip: "Included" },
    { experience: "Runway presentation", general: "Included", vip: "Included" },
    { experience: "Culinary bites", general: "Pending confirmation", vip: "Pending confirmation" },
    { experience: "Exclusive chef tasting", general: "—", vip: "Proposed" },
    { experience: "Curated gift bag", general: "—", vip: "Proposed" },
    { experience: "Exclusive giveaways", general: "—", vip: "Proposed" },
  ],
};

export const travelPage = {
  eyebrow: "Traveling in",
  heading: "Plan Your Stay",
  address: "6088 Babe Zaharias Dr, Beaumont, TX 77705",
  paragraphs: [
    "Reverie & Ember takes place at Beaumont Botanical Gardens, about five minutes from Interstate 10. Guests traveling from Houston, Louisiana, and surrounding communities can use the venue address to plan the drive.",
    "Hotel partners, group rates, and reservation deadlines will be posted here when those offers are confirmed. Unconfirmed hotel packages are not listed.",
  ],
  mapsUrl:
    "https://www.google.com/maps/search/?api=1&query=Beaumont+Botanical+Gardens+6088+Babe+Zaharias+Dr+Beaumont+TX+77705",
  mapsLabel: "Open venue map",
};

export const faqPage = {
  path: "/faq",
  navLabel: "FAQ",
  title: "FAQ | Reverie & Ember",
  description:
    "Practical questions about Reverie & Ember: tickets, the day, travel, food, dress, parking, accessibility, and photography.",
  heading: "Questions before you reserve",
  intro:
    "Essential details are here. Where a plan is still being confirmed, the answer says so. Ticket holders will receive final event details by email.",
  items: [
    {
      q: "What is Reverie & Ember?",
      a: "Reverie & Ember is a wedding and event experience presented by Timeless Consortium at Beaumont Botanical Gardens. Guests move through tablescape installations, conversations with the Makers, and a runway of bridal fashion and eveningwear.",
    },
    {
      q: "When and where does it take place?",
      a: "Saturday, March 20, 2027, at Beaumont Botanical Gardens, 6088 Babe Zaharias Dr, Beaumont, TX 77705. The published itinerary begins at 1:00 PM. The official ending time will be confirmed to ticket holders.",
    },
    {
      q: "Who is it for? Do I need to be planning a wedding?",
      a: "No. The day is for engaged couples, event planners, fashion enthusiasts, creative professionals, people planning milestone celebrations, and anyone who appreciates design and a well-made gathering.",
    },
    {
      q: "What is the difference between General Admission and VIP?",
      a: "Both tickets include access to the showcase, tablescape installations, meeting the Makers, and the runway presentation. Culinary bites are pending confirmation for both. Additional VIP offerings — chef tasting, gift bag, and giveaways — are proposed and not guaranteed until confirmed.",
    },
    {
      q: "Will food be served?",
      a: "Culinary bites are pending confirmation. A VIP chef tasting is proposed and is not yet confirmed. Final food details will be communicated to ticket holders.",
    },
    {
      q: "What should I wear?",
      a: "Dress guidance will be shared with ticket holders. The day includes bridal fashion and eveningwear, and guests are invited to dress for an afternoon celebration.",
    },
    {
      q: "Where do I park?",
      a: "Event parking details will be communicated to ticket holders. The venue is Beaumont Botanical Gardens, 6088 Babe Zaharias Dr, Beaumont, TX 77705.",
    },
    {
      q: "Is the event accessible?",
      a: "Beaumont Botanical Gardens publicly lists accessible parking, an accessible entrance, and accessible restrooms. Event-day accessibility details for Reverie & Ember will be confirmed to ticket holders. If you need a specific accommodation, note it when you purchase or reply to your ticket email.",
    },
    {
      q: "How long is the event?",
      a: "Arrival begins at 1:00 PM. Times on the itinerary are approximate. The official ending time has not been published yet and will be confirmed to ticket holders.",
    },
    {
      q: "What are the ticket policies?",
      a: "Ticket terms and the refund policy are shown at checkout before payment. Applicable sales tax is included in the advertised ticket price. No additional sales tax or processing fees are added.",
    },
    {
      q: "Can I take photographs?",
      a: "Photography guidance will be shared with ticket holders. Please plan on being present in the room; final camera rules will be confirmed with the event details.",
    },
    {
      q: "I am traveling from Houston, Louisiana, or another city. What should I know?",
      a: "Use the venue address to plan the drive into Beaumont. Hotel partners and group rates will appear under Plan Your Stay when those offers are confirmed.",
    },
  ],
};

export const images: {
  header: ImageSlot;
  arrival: ImageSlot;
  evening: ImageSlot;
  tablescape: ImageSlot;
  runway: ImageSlot;
} = {
  header: {
    src: "/images/header.jpg",
    alt: "A candlelit reception table at blue hour, set with linen, glassware, and burgundy florals beside garden windows.",
    width: 576,
    height: 1024,
  },
  arrival: {
    src: "/images/namibia/parasol-sunset-wide.jpg",
    alt: "A model in a white organza robe smiles beneath a raised paper parasol at sunset, with a cellist playing behind her. From the Namibia editorial.",
    width: 1024,
    height: 681,
  },
  evening: {
    src: "/images/evening-bridal.jpg",
    alt: "A bride in a flowing white gown and sheer veil holds a paper parasol on a hilltop deck at sunset. From the Namibia editorial.",
    width: 819,
    height: 1024,
  },
  tablescape: {
    src: "/images/the-invite-tablescape.jpg",
    alt: "A candlelit place setting with gold flatware, ivory napkins topped with burgundy orchids, and a gold vase of burgundy and white flowers.",
    width: 1024,
    height: 819,
  },
  runway: {
    src: "",
    alt: "",
    width: 0,
    height: 0,
  },
};

export const aboutPage = {
  path: "/about",
  label: "Discover",
  title: "About | Timeless Consortium",
  description:
    "About Timeless Consortium, where fashion, hospitality, and event design share the room. The featured experience is Reverie & Ember in Beaumont, Texas.",
  headline: "The room is part of the occasion.",
  paragraphs: [
    "There’s a moment when you walk into a room and slow down. You notice the light across the table, the way everyone dressed for the evening, the conversations already taking shape. You’re glad you made plans.",
    "Timeless Consortium brings together the people who know how to create that feeling. We work with designers, artisans, and creative partners to shape gatherings where fashion, hospitality, and event design share the room. Each occasion has its own character, from the first welcome to the moment you realize you’d like to stay a little longer.",
  ],
  opening: {
    src: "/images/about-opening.jpg",
    alt: "Candlelit roses and pillar candles in glass beside an oxblood curtain, with a reception room glowing through the doorway.",
    width: 819,
    height: 1024,
    position: "center 62%",
  },
};

export const featuredExperience = {
  eyebrow: "The featured experience",
  name: "Reverie & Ember",
  tagline: "For the lovers and the elegant partygoers.",
  summary:
    "A wedding and event experience of candlelit tablescapes, Makers, and a runway of bridal fashion and eveningwear at Beaumont Botanical Gardens.",
  meta: "Saturday, March 20, 2027 · Beaumont, Texas",
  button: "Explore Reverie & Ember",
  href: "/reverie-and-ember",
  image: {
    src: "/images/featured-table.jpg",
    alt: "A candlelit place setting with gold flatware, linen, and a burgundy orchid, beside a bowl of burgundy and white flowers.",
    width: 1024,
    height: 819,
    position: "center 55%",
  },
};

const namibia = (file: string) => `/images/namibia/${file}`;

export const namibiaEditorial = {
  path: "/discover/namibia-editorial",
  title: "The Namibia Editorial | Timeless Consortium",
  description:
    "A Timeless Consortium editorial photographed in Namibia: a parasol lifted into the sunset, a cello played in the open air, and the small details of the evening.",
  feature: {
    eyebrow: "A Timeless Consortium editorial",
    name: "The Namibia Editorial",
    tagline: "An evening in the last light.",
    summary:
      "A parasol lifted into the sunset, a cello played in the open air, and the small details that made the evening worth remembering.",
    button: "Explore the Editorial",
  },
  backLabel: "Back to Discover",
  heading: "The Namibia Editorial",
  location: "Photographed in Namibia: the vision behind Reverie & Ember",
  opening: [
    "The sun was still on the horizon when the musicians began to play. She lifted her parasol, and the fabric caught the last of the light. Nothing in this moment happened by accident.",
    "Every Timeless Consortium experience starts with a theme. We hand that theme to a small circle of creatives: a stylist, a designer, musicians, a photographer, a jeweler, a perfumer. We ask each one to bring it to life in their own craft. Nobody works alone. Together they build one world that people want to step into.",
    "This editorial is that method, captured in Namibia. We didn’t wait for a wedding to prove what our team can do. We made the evening ourselves, so couples, families and partners can see it before they say yes.",
  ],
  next: {
    heading: "From Namibia to Southeast Texas",
    paragraphs: [
      "The same approach now comes to Beaumont. Reverie & Ember opens Saturday, March 20, 2027 at the Beaumont Botanical Gardens. It’s a whole evening of designers, décor, music, food and fashion, all built around one theme by one team.",
      "What you see here is the standard we bring. Reverie & Ember is your chance to be part of it, whether you’re a couple planning your day, a creative who wants a seat at the table, or a partner who wants to be seen with work like this.",
    ],
    button: "Be part of Reverie & Ember →",
    href: "/reverie-and-ember",
  },
  credits: {
    heading: "Credits",
    place: {
      handle: "@rivercrossinglodge_windhoek",
      href: "https://www.instagram.com/rivercrossinglodge_windhoek/",
    },
    lines: [
      { role: "Muse", handle: "@sasha.inichas", href: "https://www.instagram.com/sasha.inichas/" },
      { role: "MuA", handle: "@shonique_beauty", href: "https://www.instagram.com/shonique_beauty/" },
      {
        role: "Hairstylist",
        handle: "@mayas_makeup_and_makeovers",
        href: "https://www.instagram.com/mayas_makeup_and_makeovers/",
      },
      { role: "Designer", handle: "@stkeyfashions", href: "https://www.instagram.com/stkeyfashions/" },
      { role: "Earrings", handle: "@kashosphere", href: "https://www.instagram.com/kashosphere/" },
      { role: "Florist", handle: "@ria_the_florist", href: "https://www.instagram.com/ria_the_florist/" },
      {
        role: "Classical music",
        handle: "@cuatrostrings",
        href: "https://www.instagram.com/cuatrostrings/",
      },
      { role: "Photographer", handle: "@alpo.keen", href: "https://www.instagram.com/alpo.keen/" },
    ],
    motto: "Culture · Legacy · Purpose",
  },
  hero: {
    src: namibia("parasol-sunset-wide.jpg"),
    alt: "A model in a white organza robe with rosette collar smiles beneath a raised paper parasol at sunset, sheer veil sweeping across the frame as a cellist plays behind her.",
    width: 1024,
    height: 681,
    position: "22% 30%",
  },
  spreads: [
    [
      {
        src: namibia("full-length-veil.jpg"),
        alt: "Full-length portrait of the model on a wooden deck at sunset, parasol raised and a long sheer veil billowing around her white gown.",
        width: 819,
        height: 1024,
        caption: "The full silhouette: one gown, one veil, and the evening wind doing the rest.",
      },
      {
        src: namibia("under-the-parasol.jpg"),
        alt: "Close-up of the model beneath her paper parasol, eyes lowered, rosettes at her collar and a veil framing the sunset behind her.",
        width: 681,
        height: 1024,
        caption: "Beneath the parasol, where styling and setting become one story.",
      },
    ],
    [
      {
        src: namibia("cellist.jpg"),
        alt: "A cellist in a grey waistcoat plays with his eyes closed on an open-air deck at dusk, a flutist beside him.",
        width: 681,
        height: 1024,
        caption: "A hand on the cello as the sky turns. Live music that guests remember.",
      },
      {
        src: namibia("flutist.jpg"),
        alt: "A flutist in a dark suit plays before a music stand at blue hour, city lights glowing on the horizon behind him.",
        width: 681,
        height: 1024,
        caption: "The flute, with the lights coming on below.",
      },
    ],
    [
      {
        src: namibia("opening-the-box.jpg"),
        alt: "The model, seated on a bed with a teal throw, smiles as she lifts the lid of a white presentation box.",
        width: 819,
        height: 1024,
        caption: "The moment before the gift is opened.",
      },
      {
        src: namibia("the-gift.jpg"),
        alt: "The model laughs with delight as she holds a small black velvet box, sheer sleeves gathered at her wrists.",
        width: 819,
        height: 1024,
        caption: "Opened. A memory made, not just a gift given.",
      },
    ],
    [
      {
        src: namibia("hands-on-the-box.jpg"),
        alt: "Detail of manicured hands reaching into a white presentation box lined with black velvet ring boxes.",
        width: 681,
        height: 1024,
        caption: "Detail: velvet boxes inside the presentation case.",
      },
      {
        src: namibia("timeless-accord.jpg"),
        alt: "Four Timeless Accord fragrance bottles with gold caps lined up on a white marble ledge beside white roses and eucalyptus.",
        width: 1024,
        height: 681,
        caption: "Timeless Accord, set beside white roses. Our signature scent finishes the scene.",
      },
    ],
  ],
};

export const pages = {
  home: {
    title: "Reverie & Ember | Timeless Consortium",
    description:
      "Reverie & Ember is a wedding and event experience at Beaumont Botanical Gardens in Beaumont, Texas, on Saturday, March 20, 2027. Reserve your place.",
  },
  event: {
    title: "Reverie & Ember | Wedding and event experience in Beaumont, Texas",
    description:
      "Reverie & Ember is a wedding and event experience in Beaumont, Texas, at Beaumont Botanical Gardens on Saturday, March 20, 2027.",
  },
  evening: {
    title: "The Day | Reverie & Ember itinerary",
    description:
      "The guest itinerary for Reverie & Ember at Beaumont Botanical Gardens — arrival, the grand reveal, the runway, and the VIP experience.",
  },
  vendor: {
    title: "The Makers of Reverie & Ember | Timeless Consortium",
    description:
      "Meet the businesses and creatives behind the florals, fashion, food, and design of Reverie & Ember.",
  },
  faq: {
    title: "FAQ | Reverie & Ember",
    description:
      "Practical questions about Reverie & Ember: tickets, the day, travel, food, dress, parking, accessibility, and photography.",
  },
  vendorRequest: {
    title: "Apply to Exhibit | Timeless Consortium",
    description:
      "Apply to exhibit at Reverie & Ember. Tell Timeless Consortium about your business, your work, and how you’d like to take part.",
  },
};

export const tickets = {
  /** "updates" before sales open. "sales" once checkout is ready. */
  phase: "updates" as "updates" | "sales",
  /** Midnight Central Time. The countdown ends and approved online sales open here. */
  launchAt: "2027-01-01T00:00:00-06:00",
  signupUrl: "",
  checkoutUrl: "",
};

export const ticketSignup = {
  buttonLabel: "Join the List",
  heading: "Be the first to hear when tickets go on sale.",
  supporting:
    "Sign up for the Reverie & Ember ticket release and a first look at what’s planned for the evening.",
  emailLabel: "Email address",
  submitLabel: "Join the List",
  success: "You’re on the list. We’ll email you when tickets go on sale.",
  unconfigured:
    "Ticket-release signup is not connected yet. Set RESEND_API_KEY and RESEND_FROM_WELCOME to send the announcement list.",
  invalidEmail: "Enter a valid email address.",
  failure: "We could not complete your signup. Please try again.",
};

export const hotel = {
  confirmed: false,
  name: "",
  photo: "",
  photoAlt: "",
  photoWidth: 0,
  photoHeight: 0,
  bookingUrl: "",
  groupRate: "",
  reservationDeadline: "",
  note: "",
};

export const hotelPreview = {
  name: "[Hotel Name]",
  photo: "/images/hotel-room.jpg",
  photoAlt:
    "A hotel room at dusk with white linens, a burgundy throw, and a window onto trees. Not a confirmed hotel partner.",
  photoWidth: 1024,
  photoHeight: 372,
  groupRate: "[Group rate]",
  reservationDeadline: "[Reservation deadline]",
};

export const leadDecorPartner = {
  eyebrow: "Lead Décor Partner",
  name: "The Invite",
  credit: "The setting, by The Invite",
  summary:
    "The Invite brings the décor of Reverie & Ember to life through event rentals, styling, and installations that set the tone from the moment guests arrive.",
  role: "Lead Décor Partner",
  specialty: "Event Décor, Rentals & Styling",
  buttonLabel: "Visit The Invite",
  url: "https://theinvitetx.com/",
  logo: {
    /** Local path to the approved logo. Leave blank to show the name in serif type. */
    src: "/brand/the-invite-logo.png",
    alt: "The Invite — Event Decor, Props, Design",
    width: 1024,
    height: 1024,
  },
  photo: {
    src: "/images/the-invite-tablescape.jpg",
    alt: "A candlelit place setting with gold flatware, ivory napkins topped with burgundy orchids, and a gold vase of burgundy and white flowers beside a floral arch.",
    width: 1024,
    height: 819,
    caption: "",
  },
};

export const vendor = {
  navLabel: "The Makers",
  title: "The Makers",
  intro: "Meet the businesses and creatives behind the florals, fashion, food, and design of Reverie & Ember.",
  deadline: "February 16, 2027",
  paragraphs: [
    "Reverie & Ember brings wedding and event design, eveningwear, candlelit tablescapes, and the runway into one afternoon at Beaumont Botanical Gardens. Each confirmed Maker will have a profile with the business, specialty, portfolio, biography, and website.",
  ],
  sponsorNote: "For Sponsorship inquiries go to",
  requestPath: "/vendor-hub/request",
  requestLabel: "Apply to Exhibit",
  formTitle: "Apply to Exhibit",
  formIntro:
    "Show us what you’d bring to Reverie & Ember. Tell us about your business, share your work, and give us a sense of how you’d like to participate. Applications are due by February 16, 2027.",
  confirmation:
    "We received your application. Our team will review your submission and follow up by email with a decision and any next steps.",
  selectedTitle: "Meet the Makers",
  previewTitle: "Preview the Vendor Directory",
  previewNote: "Sample profiles for layout preview.",
  selectedEmpty: "Confirmed Makers will be announced here, each with a dedicated profile.",
  profileBack: "Back to The Makers",
  profilePortfolio: "View portfolio",
  profileWebsite: "Visit website",
  placeholderEyebrow: "The Makers",
  placeholderLine1: "A place for",
  placeholderLine2: "your brand.",
  sponsorLink: "Sponsorship inquiries",
};

export const vendorProgram = {
  agreement:
    "I agree to participate in Reverie & Ember as described in the participation details, including the deadline and any fee listed for this acceptance.",
  eventDay: {
    /** Set released to true only when the instructions below are ready to show. */
    released: false,
    loadIn: "",
    parking: "",
    setup: "",
    contact: "",
  },
};

export const sponsorPage = {
  path: "/partner-with-us",
  title: "Partner With Us | Timeless Consortium",
  description:
    "Request sponsorship information for Reverie & Ember. Sponsorship inquiries are separate from vendor participation.",
  heading: "Partner With Us",
  intro:
    "Sponsorship is separate from vendor participation. Tell us whether you are interested in financial support, an in-kind contribution, or a conversation about options.",
  submitLabel: "Request Sponsorship Information",
  confirmation:
    "We received your sponsorship inquiry. Our team will review it and follow up by email.",
};

export const contacts = {
  /** https:// or mailto: — shown only after this is set. */
  sponsorshipUrl: "",
};

export const publicCopy = {
  ticketsPending:
    "Ticket-release notifications for Reverie & Ember will open here when signup is connected.",
  hotelPending:
    "A hotel partner, group rate, and reservation deadline will be posted here when those offers are confirmed.",
};
