// ── Static catalogs the dashboard renders ──
// The signal vocabulary, the deal stages, the recommended services and the
// discovery provider menu, carried over from the original project so every
// screen reads the same.

export const SIGNAL_CATALOG = [
  { code: "SERP_RANK", label: "Search rank position", category: "discovery", value_type: "num", collector: "discover", cost_note: "~$0.006 per search at depth 30 (paid SERP API, Live endpoint)", description: "Where the business ranks organically for a '<service> <city>' search (the search phrase is stored with it). The most useful prospecting signal there is: positions 11-30 are the sweet spot. Visible enough to be trying, not winning yet. Top 10 are already winning (harder sell); 31+ are cheaper but less motivated. Rank depends on where the searcher stands: this is the view from the city centre." },
  { code: "IN_LOCAL_PACK", label: "In the Google local 3-pack", category: "discovery", value_type: "num", collector: "discover", cost_note: "included in the organic rank search above", description: "Holds one of the three map slots above the organic results for a '<service> <city>' search (value = slot 1-3; ads excluded). These businesses are already winning local search. Exclude them to find the ones who aren't, or target them with something else." },
  { code: "MAPS_RANK", label: "Google Maps rank position", category: "discovery", value_type: "num", collector: "discover", cost_note: "~$0.002 per Maps search of up to 100 results (paid SERP API)", description: "Where the business appears in Google Maps for a '<service> <city>' search from the city centre (the search phrase is stored with it). Outside the top 3 on the map means outside the local pack most searchers see. Also finds businesses with no website at all." },
  { code: "FOUND_IN_SERP", label: "Discovered via search", category: "discovery", value_type: "text", collector: "discover", cost_note: "included in the search above", description: "The business appeared in a target-market search. This is how Sellbird found it at all." },
  { code: "NO_WEBSITE", label: "No website at all", category: "discovery", value_type: "bool", collector: "discover", cost_note: "included in the business listing lookup", description: "The business has a listing and a phone number but no site. If you sell websites this is the highest-intent signal that exists. And it is a filter you can query for directly, not something you infer." },
  { code: "UNCLAIMED_LISTING", label: "Unclaimed Google listing", category: "discovery", value_type: "bool", collector: "discover", cost_note: "included in the business listing lookup", description: "Nobody has claimed their Google Business Profile, so they are not managing how they show up locally. Strong signal for anyone selling local marketing." },
  { code: "REVIEW_RATING", label: "Review rating", category: "discovery", value_type: "num", collector: "discover", cost_note: "included in the business listing lookup", description: "Their average star rating. Useful in both directions: a low rating is a reputation problem to solve, a high one with few reviews is proof they are good but invisible." },
  { code: "REVIEW_COUNT", label: "Number of reviews", category: "discovery", value_type: "num", collector: "discover", cost_note: "included in the business listing lookup", description: "How many reviews they have. A rough proxy for size and for how much attention they pay to their online presence." },
  { code: "INCUMBENT_AGENCY", label: "Has a marketing/web agency", category: "profile", value_type: "text", collector: "profile", cost_note: "free (homepage HTML)", description: "An agency credited in the site footer ('Website by X'). High-value: it tells you who you're displacing, and every detection builds a roster you can target as a whole book of business. Only recorded when the credit wording is explicit. A wrong incumbent is worse than none." },
  { code: "RUNNING_GOOGLE_ADS", label: "Running Google Ads", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (homepage HTML)", description: "Google Ads tag on the site. They are spending on acquisition TODAY. Strong budget signal." },
  { code: "RUNNING_META_ADS", label: "Running Meta/Facebook Ads", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (homepage HTML)", description: "Meta Pixel on the site. Actively spending on paid social." },
  { code: "TECH_STACK", label: "Website platform / tools", category: "profile", value_type: "text", collector: "profile", cost_note: "free (homepage HTML)", description: "What the site is built on and which tools it runs (WordPress, Shopify, HubSpot, chat widgets, booking tools)." },
  { code: "NO_SCHEMA_MARKUP", label: "Missing structured data", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (homepage HTML)", description: "No JSON-LD schema markup. A concrete, checkable SEO gap you can name in an email." },
  { code: "NO_ONLINE_BOOKING", label: "No online booking/scheduling", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (homepage HTML)", description: "No booking or scheduling widget detected. Leads have to phone in, so after-hours demand is lost." },
  { code: "SITE_PAGE_COUNT", label: "Site size", category: "profile", value_type: "num", collector: "profile", cost_note: "free (sitemap.xml)", description: "Page count from sitemap.xml. A very thin site suggests little investment; a large stale one suggests neglect." },
  { code: "BLOG_STALE", label: "Content gone stale", category: "profile", value_type: "num", collector: "profile", cost_note: "free (sitemap.xml)", description: "No new content in a long time. Content marketing started and abandoned." },
  { code: "BLOCKS_AI_CRAWLERS", label: "Blocks AI crawlers", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (robots.txt)", description: "robots.txt blocks AI crawlers. They'll be invisible in AI search answers." },
  { code: "YC_BACKED", label: "Backed by Y Combinator", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (homepage HTML)", description: "The company says on its own site that it's YC-backed (a batch like W24, a YC badge, or a link to its YC page). Pairs with the YC-startups discovery preset and the startup-founder writing playbook." },
  { code: "ACCELERATOR", label: "Went through an accelerator", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (homepage and About page)", description: "The company says on its own site that an accelerator backed it: Techstars, 500 Global, Antler, Entrepreneur First, South Park Commons, Neo, AI Grant, a16z speedrun, Pioneer or Plug and Play, with the cohort when stated. YC is YC_BACKED. Pairs with the accelerator discovery preset and the startup-founder writing playbook." },
  { code: "FUNDING_ROUND", label: "Announced a funding round", category: "profile", value_type: "bool", collector: "profile", cost_note: "free (homepage, About, press page)", description: "The company announces its own raise on its site (\"we raised\", \"Acme raises $12M Series A\"): round, amount and date when stated. Raises over 18 months old aren't written to as news. Pairs with the recently-funded discovery preset." },
  { code: "HIRING_ROLE", label: "Hiring for a relevant role", category: "profile", value_type: "text", collector: "profile", cost_note: "free (careers page or public job-board feed)", description: "An open role that implies they're buying in your category right now: one of your hiring_signals roles (or ICP titles) on the Greenhouse, Lever, Ashby or Workable board their site links to, with department, location and posting date, or a role listed on their careers page." },
  { code: "OPEN_ROLES", label: "Open roles on their job board", category: "profile", value_type: "num", collector: "profile", cost_note: "free (public job-board feed, one request)", description: "How many roles are open on the Greenhouse, Lever, Ashby or Workable board their site links to. A growing team is a budget signal; zero is a quiet one." },
  { code: "CONTACT_FOUND", label: "Named contact found", category: "people", value_type: "text", collector: "people", cost_note: "free (team page)", description: "A named person scraped from the team/about page, with their title." },
  { code: "DECISION_MAKER_TITLE", label: "Decision-maker title", category: "people", value_type: "text", collector: "people", cost_note: "free (team page)", description: "Title matches an owner/decision-maker pattern (Owner, President, Practice Manager, Marketing Director)." },
  { code: "REGISTRY_VERIFIED", label: "Confirmed in a public registry", category: "people", value_type: "text", collector: "people", cost_note: "free (public registry API)", description: "The person was confirmed in an authoritative public registry (licensing board, professional registry). Also filters out scraping artifacts. A name that matches nothing usually wasn't a person." },
  { code: "LIKELY_OWNER", label: "Likely the owner", category: "people", value_type: "bool", collector: "people", cost_note: "free (company website)", description: "The company's own website says this person owns or founded it: an Owner/Founder/President title, a sentence like 'owned and operated by' or a schema.org founder. Former, retired and late owners don't count. The evidence is kept with the fact." },
  { code: "EMAIL_PATTERN", label: "Company email pattern", category: "verification", value_type: "text", collector: "verify", cost_note: "free, or ~1 lookup credit", description: "The domain's address format (first.last@, flast@). One real address cracks the whole company." },
  { code: "EMAIL_STATUS", label: "Email deliverability", category: "verification", value_type: "text", collector: "verify", cost_note: "1 verification credit (free tiers available)", description: "Whether the address is verified, catch-all/risky, an unverified guess, or invalid." },
  { code: "CONTACT_FORM_URL", label: "Contact form available", category: "verification", value_type: "text", collector: "profile", cost_note: "free (site HTML)", description: "A contact form on the site. Worth knowing because it reaches the business without needing an email address at all. And roughly half of domains can't be email-verified." },
];

export const CATEGORY_META: Record<string, { label: string; blurb: string }> = {
  discovery: {
    label: "Discovery: who exists",
    blurb: "How Sellbird finds businesses at all, and how visible they are. This is the only stage that costs money.",
  },
  profile: {
    label: "Profile: what they are",
    blurb: "Read from the pages a business already publishes. Free, no AI tokens, three HTTP requests per company. These are the signals that make an email specific.",
  },
  people: {
    label: "People: who decides",
    blurb: "Named humans and whether they're the one who can say yes.",
  },
  verification: {
    label: "Contactability: can you reach them",
    blurb: "Whether the address will actually deliver, and what to do when it won't.",
  },
};
export const CATEGORY_ORDER = ["discovery", "profile", "people", "verification"];

export const STAGES = ["new", "talking", "meeting_booked", "proposal", "won", "lost"] as const;
export const STAGE_LABELS: Record<string, string> = {
  new: "New", talking: "Talking", meeting_booked: "Meeting booked", proposal: "Proposal", won: "Won", lost: "Lost",
};
export const SOURCES = ["cold_email", "import", "form", "call", "text", "mention", "referral", "other"];
export const SOURCE_LABELS: Record<string, string> = {
  cold_email: "Cold email", import: "Import", form: "Form", call: "Call", text: "Text",
  mention: "Mention", referral: "Referral", other: "Other",
};
export const STAGE_FOR_STATUS: Record<string, string> = {
  replied: "talking", interested: "talking", accepted_offer: "talking", meeting: "meeting_booked",
  not_interested: "lost", opted_out: "lost", lost: "lost", bounced: "lost",
};
export function cleanStage(value: unknown): string {
  const k = String(value ?? "").trim().toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
  return (STAGES as readonly string[]).includes(k) ? k : "";
}
export function cleanSource(value: unknown): string {
  const k = String(value ?? "").trim().toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
  if (!k) return "cold_email";
  return SOURCES.includes(k) ? k : "other";
}

export const RECOMMENDED = {
  jobs: {
    warmup: {
      job: "warmup", label: "Warm up your mailbox", service: "trulyinbox",
      why: "It warms a new mailbox before cold email and keeps it out of spam after, and Sellbird reads its inbox rate to tell you when you are ready.",
      name: "TrulyInbox", url: "https://trulyinbox.com", affiliate: false,
      free: "",
    },
    verify: {
      job: "verify", label: "Check addresses before sending", service: "reoon",
      why: "The best free tier for cold-email checks: 600 a month. For Microsoft 365 and Google Workspace domains that accept any address, add ZeroBounce too.",
      name: "Reoon", url: "https://www.reoon.com/email-verifier/", affiliate: false,
      free: "",
    },
    verify_catchall: {
      job: "verify_catchall", label: "Check addresses at Microsoft 365 and Google Workspace domains", service: "zerobounce",
      why: "The one that tells real addresses from fake ones at domains that accept everything. 100 free a month.",
      name: "ZeroBounce", url: "https://www.zerobounce.net/members/signup", affiliate: false,
      free: "",
    },
    businesses: {
      job: "businesses", label: "Find more businesses", service: "dataforseo",
      why: "The most complete list of local businesses for the price: about $0.37 per 1,000, with phone, rating and whether they have a website. $1 of free credit to try it.",
      name: "DataForSEO", url: "https://app.dataforseo.com/register", affiliate: false,
      free: "OpenStreetMap, built in: no account, no cost. Thin for trades that work from a van (roofers, plumbers), because it maps premises.",
    },
    people: {
      job: "people", label: "Find the right person at each one", service: "hunter",
      why: "Its domain search learns a company's address pattern in one lookup, so Sellbird checks one address instead of guessing. 25 searches a month free.",
      name: "Hunter", url: "https://hunter.io/users/sign_up", affiliate: false,
      free: "Built in: Sellbird reads each company's own site for the owner and the address pattern. No account, no cost.",
    },
  },
  disclosure: "",
};

export const DISCOVERY_PROVIDERS = [
  {
    key: "osm", label: "OpenStreetMap (Overpass)", kind: "listings",
    blurb: "Free public map data. No signup, no key, no card. Try the whole pipeline for nothing before you pay anyone.",
    cost_note: "free", free_tier: "unlimited, within community rate etiquette",
    signup_url: "https://www.openstreetmap.org", signup_tag: "",
    caveat: "Coverage is thin for any trade without a storefront. OSM maps premises, so it holds under 2,000 roofers for the entire US. Great for a free trial run or as a cross-reference; not a complete list.",
    env_keys: [], configured: true, needs_key: false,
  },
  {
    key: "dataforseo_listings", label: "DataForSEO Business Listings", kind: "listings",
    blurb: "Enumerate every business of a type within a radius, with phone, domain, rating and whether the listing is claimed. Best choice for local trades, clinics and contractors.",
    cost_note: "$0.372 per 1,000 businesses ($0.012/query + $0.00036 each)", free_tier: "$1 signup credit; $50 minimum deposit to go live",
    signup_url: "https://app.dataforseo.com/register", signup_tag: "",
    caveat: "No email addresses. Sellbird resolves those in a later stage.",
    env_keys: ["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"], configured: false, needs_key: true,
  },
  {
    key: "serper", label: "Serper web search", kind: "search",
    blurb: "Search-driven discovery: companies whose pages say what you look for, including startups that say they're YC-backed or hiring your roles.",
    cost_note: "~$0.30-$1.00 per 1,000 searches", free_tier: "2,500 free searches, no card",
    signup_url: "https://serper.dev", signup_tag: "",
    caveat: "Results are web pages, not a business list: more noise, and no phone or rating.",
    env_keys: ["SERPER_API_KEY"], configured: false, needs_key: true,
  },
];

// A friendly term maps to the OSM tags that carry those businesses.
export const OSM_TAG_MAP: Array<[string, string[]]> = [
  ["roof", ["craft=roofer", "shop=roofing"]],
  ["plumb", ["craft=plumber"]],
  ["hvac", ["craft=hvac"]],
  ["air condition", ["craft=hvac"]],
  ["electric", ["craft=electrician"]],
  ["dentist", ["amenity=dentist"]],
  ["dental", ["amenity=dentist"]],
  ["lawyer", ["office=lawyer"]],
  ["attorney", ["office=lawyer"]],
  ["contractor", ["craft=builder", "office=construction_company"]],
  ["renovat", ["craft=builder", "office=construction_company"]],
  ["remodel", ["craft=builder"]],
  ["landscap", ["craft=gardener", "shop=garden_centre"]],
  ["pool", ["shop=swimming_pool", "craft=pool_builder"]],
  ["window", ["craft=window_construction", "shop=window_blind"]],
  ["paint", ["craft=painter"]],
  ["floor", ["shop=flooring", "craft=floorer"]],
  ["clean", ["craft=cleaning", "shop=dry_cleaning"]],
  ["pest", ["craft=pest_control"]],
  ["garage door", ["craft=garage_door", "shop=garage_door"]],
  ["chimney", ["craft=chimney_sweep"]],
  ["clinique", ["amenity=clinic", "amenity=dentist"]],
  ["clinic", ["amenity=clinic", "amenity=dentist"]],
  ["chiropract", ["healthcare=chiropractor"]],
  ["physio", ["healthcare=physiotherapist"]],
  ["veterinar", ["amenity=veterinary"]],
  ["account", ["office=accountant"]],
  ["pharmac", ["amenity=pharmacy"]],
  ["restaurant", ["amenity=restaurant"]],
  ["cafe", ["amenity=cafe"]],
  ["bakery", ["shop=bakery"]],
  ["salon", ["shop=hairdresser", "shop=beauty"]],
  ["barber", ["shop=hairdresser"]],
  ["gym", ["leisure=fitness_centre"]],
  ["fitness", ["leisure=fitness_centre"]],
  ["yoga", ["leisure=fitness_centre", "shop=massage"]],
  ["auto repair", ["shop=car_repair"]],
  ["mechanic", ["shop=car_repair"]],
  ["car wash", ["shop=car_wash"]],
  ["towing", ["shop=car_repair"]],
  ["moving", ["office=moving_company"]],
  ["storage", ["office=storage_rental"]],
  ["real estate", ["office=estate_agent"]],
  ["realtor", ["office=estate_agent"]],
  ["insurance", ["office=insurance"]],
  ["travel", ["shop=travel_agency"]],
  ["photo", ["shop=photo", "craft=photographer"]],
  ["copy", ["shop=copyshop"]],
  ["print", ["shop=copyshop"]],
  ["tailor", ["shop=tailor"]],
  ["florist", ["shop=florist"]],
  ["funeral", ["shop=funeral_directors"]],
  ["optician", ["shop=optician"]],
  ["hearing", ["shop=hearing_aids"]],
  ["massage", ["shop=massage"]],
  ["tattoo", ["shop=tattoo"]],
  ["driving school", ["amenity=driving_school"]],
  ["daycare", ["amenity=kindergarten"]],
  [" daycare", ["amenity=kindergarten"]],
  ["garderie", ["amenity=kindergarten"]],
  ["toiture", ["craft=roofer"]],
  ["plombier", ["craft=plumber"]],
  ["menuisier", ["craft=carpenter"]],
  ["charpente", ["craft=carpenter"]],
  ["carpenter", ["craft=carpenter"]],
  ["jardin", ["craft=gardener"]],
  ["excavat", ["craft=excavation_operator"]],
  ["weld", ["craft=welder"]],
  ["locksmith", ["craft=locksmith"]],
  ["serrurier", ["craft=locksmith"]],
  ["catering", ["shop=deli", "craft=caterer"]],
  ["traiteur", ["craft=caterer"]],
];
