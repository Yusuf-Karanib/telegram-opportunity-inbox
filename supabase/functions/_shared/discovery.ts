import type {
  OpportunityCategory,
  OpportunityDecisionDetails,
  OpportunityEvidenceLevel,
  OpportunityListingStatus,
} from "./types.ts";
import { extractOpportunityPage, opportunityPanelText } from "./opportunity-page.ts";
import {
  canonicalizeUrl,
  cleanText,
  datePrecision,
  dubaiDateString,
  normalizeKey,
  parseDubaiDate,
} from "./utils.ts";

export interface DiscoveryCandidateInput {
  sourceKey: string;
  sourceUrl: string;
  sourceName: string;
  name: string;
  organization: string;
  category: OpportunityCategory;
  sourceText: string;
  deadlineAt: string | null;
  deadlineRaw: string | null;
  deadlinePrecision: "date" | "datetime" | null;
  eventAt: string | null;
  eventRaw: string | null;
  eventPrecision: "date" | "datetime" | null;
  nextAction: string;
  notes: string;
  decisionDetails: OpportunityDecisionDetails;
}

export interface ExistingDiscoveryCandidateSnapshot {
  status: string;
  errorMessage?: string | null;
  eventAt?: string | null;
  deadlineAt?: string | null;
  listingStatus?: OpportunityListingStatus | null;
  opportunityId?: string | null;
}

export interface OpportunitySearchQuery {
  key: string;
  query: string;
  searchLanguage?: "en" | "ar";
  freshness?: "pd" | "pw" | "pm" | "py";
}

export interface DirectListingSource {
  key: string;
  name: string;
  url: string;
  organization: string;
  allowedHosts: string[];
  pathPattern: RegExp;
  anchorTextPattern?: RegExp;
  maximumLinks: number;
}

export interface ChallengeOnApiResponse {
  data?: Array<{
    id?: unknown;
    attributes?: Record<string, unknown>;
    relationships?: Record<string, unknown>;
  }>;
  included?: Array<{
    id?: unknown;
    type?: unknown;
    attributes?: Record<string, unknown>;
  }>;
}

export interface BraveWebResult {
  title?: unknown;
  url?: unknown;
  description?: unknown;
  page_age?: unknown;
  extra_snippets?: unknown;
  profile?: unknown;
  deep_results?: unknown;
  page_text?: string;
}

interface GdgEventSummary {
  title?: unknown;
  start_date?: unknown;
  event_type_title?: unknown;
  description?: unknown;
  description_short?: unknown;
  url?: unknown;
}

interface GdgEventDetail extends GdgEventSummary {
  id?: unknown;
  chapter_title?: unknown;
  completed?: unknown;
  is_hidden?: unknown;
  end_date_iso?: unknown;
  start_date_iso?: unknown;
  event_timezone?: unknown;
  audience_type?: unknown;
  registration_required?: unknown;
  allow_registration_as_a_guest?: unknown;
  is_virtual_event?: unknown;
  venue_name?: unknown;
  venue_address?: unknown;
  venue_city?: unknown;
  venue_state?: unknown;
  tags?: unknown;
}

const RELEVANT_TECH = /\b(ai|artificial intelligence|machine learning|computer science|software|developer|development|cloud|robot(?:ics)?|automation|coding|programming|startup|hackathon|devfest|data(?: science)?|cybersecurity|deep tech|digital|innovation|engineering|web|android|flutter|google|technology|technical)\b|الذكاء الاصطناعي|تعلم الآلة|علوم الحاسوب|البرمجيات|البرمجة|الحوسبة السحابية|الروبوتات|الأمن السيبراني|الابتكار|التكنولوجيا|التقنية|الهندسة/i;
const NON_OPPORTUNITY_LISTING = /\b(?:promo(?:tional)?|discount) code\b|\bpromo code guide\b/i;

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nextData(html: string): Record<string, unknown> {
  const opening = '<script id="__NEXT_DATA__" type="application/json">';
  const start = html.indexOf(opening);
  if (start < 0) throw new Error("Official page data was not found");
  const bodyStart = start + opening.length;
  const end = html.indexOf("</script>", bodyStart);
  if (end < 0) throw new Error("Official page data was incomplete");
  const parsed = JSON.parse(html.slice(bodyStart, end)) as Record<string, unknown>;
  const props = objectValue(parsed.props);
  const pageProps = objectValue(props?.pageProps);
  if (!pageProps) throw new Error("Official page data had an unexpected shape");
  return pageProps;
}

function plainText(html: unknown, maximumLength: number): string {
  return cleanText(String(html ?? "")
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'"), maximumLength);
}

function textValue(value: unknown, maximumLength: number): string {
  return typeof value === "string" ? cleanText(value, maximumLength) : "";
}

export function gdgUpcomingEventUrls(html: string): string[] {
  const pageProps = nextData(html);
  const prerender = objectValue(pageProps.prerenderData);
  const upcoming = objectValue(prerender?.upcomingEvents);
  const results = Array.isArray(upcoming?.results) ? upcoming.results : [];
  const urls = results.map((item) => {
    const summary = objectValue(item) as GdgEventSummary | null;
    return canonicalizeUrl(summary?.url);
  }).filter((url): url is string => Boolean(url));
  return [...new Set(urls)].slice(0, 10);
}

function gdgRegistrationStatus(text: string): OpportunityListingStatus {
  // A closed discount tier or a sold-out previous edition says nothing about ordinary admission.
  const admission = text.split(/(?<=[.!?;])\s+|\n+/)
    .filter((line) => !/\b(?:last year|previous edition|early[- ]bird|vip (?:pass|tickets?)|if .{0,40}(?:full|sell[s]? out|sold out)|(?:is |are )?not (?:yet )?(?:fully booked|sold out|closed))\b/i.test(line))
    .join("\n");
  if (CANCELLED_SIGNAL.test(admission) || isClearlyClosedOpportunity(admission) ||
    /\b(?:(?:registration|rsvps?) (?:is |are )?closed|fully booked|sold out|no (?:more )?(?:places|seats|tickets) (?:left|available)|wait[- ]?list[- ]only|join (?:our |the )?wait[- ]?list|invitation[- ]only|invite[- ]only)\b/i.test(admission)) {
    return "closed";
  }
  if (NOT_OPEN_SIGNAL.test(admission)) return "not_open_yet";
  if (/\b(?:registration|rsvps?|ticket sales)\s+(?:(?:is|are)\s+)?(?:now\s+)?open\b|\b(?:register|rsvp|book tickets?) now\b|التسجيل مفتوح/i.test(admission)) {
    return "open";
  }
  return "unverified";
}

export function gdgCandidateFromEventPage(
  html: string,
  sourceName: string,
  checkedAt = new Date(),
): DiscoveryCandidateInput | null {
  const pageProps = nextData(html);
  const event = objectValue(pageProps.eventData) as GdgEventDetail | null;
  if (!event || event.completed === true || event.is_hidden === true) return null;

  const title = textValue(event.title, 180);
  const organization = textValue(event.chapter_title, 160) || sourceName;
  const sourceUrl = canonicalizeUrl(event.url);
  const startValue = textValue(event.start_date_iso, 80) || textValue(event.start_date, 80);
  const start = new Date(startValue);
  if (!title || !sourceUrl || !Number.isFinite(start.getTime()) || start <= checkedAt) return null;

  const description = plainText(event.description || event.description_short, 2_000);
  const registrationType = textValue(event.event_type_title, 100);
  const registrationText = [title, registrationType, description].join("\n");
  const registrationStatus = gdgRegistrationStatus(registrationText);
  if (registrationStatus === "closed" || registrationStatus === "not_open_yet") return null;
  const dateConflict = eventDateConflict(description, start, textValue(event.event_timezone, 80) || "Asia/Dubai");
  const tags = Array.isArray(event.tags) ? event.tags.map((tag) => String(tag)).join(" ") : "";
  if (NON_OPPORTUNITY_LISTING.test(`${title} ${description}`)) return null;
  if (!RELEVANT_TECH.test(`${title} ${description} ${tags}`)) return null;

  const category: OpportunityCategory = /\bhackathon\b/i.test(`${title} ${description}`)
    ? "hackathon"
    : /\bcompetition|challenge\b/i.test(`${title} ${description}`)
    ? "competition"
    : "event";
  const registration = registrationType ||
    (event.registration_required === true ? "Registration required; cost not stated" : "Not stated");
  const virtual = event.is_virtual_event === true || textValue(event.audience_type, 30) === "VIRTUAL";
  const locationParts = virtual
    ? ["Online"]
    : [event.venue_name, event.venue_address, event.venue_city, event.venue_state]
      .map((value) => textValue(value, 180))
      .filter((value, index, all) => value && all.indexOf(value) === index && value.toLowerCase() !== "tba");
  const location = locationParts.join(", ") || "Venue not announced";
  const access = event.registration_required === true
    ? event.allow_registration_as_a_guest === true
      ? "Registration required; guest registration allowed"
      : "Registration required; guest access not stated"
    : "Registration requirement not stated";
  const end = textValue(event.end_date_iso, 80);
  const checkedDate = dubaiDateString(checkedAt);
  const notes = [
    `Cost: ${registration}`,
    `Location: ${location}`,
    "Eligibility: Not stated on the official event page",
    "Nationality/residency restrictions: Not stated",
    "Student restrictions: Not stated",
    `Access: ${access}`,
    "Listing status: Upcoming on the official organizer page",
    `Date checked: ${checkedDate}`,
    `Discovery source: ${sourceName}`,
    ...(end && !dateConflict ? [`Event end: ${end}`] : []),
    ...(dateConflict ? [`Date needs confirmation: ${dateConflict}`] : []),
  ].join("\n");
  const sourceText = [title, organization, description, notes].filter(Boolean).join("\n");
  const id = Number(event.id);
  const decisionDetails: OpportunityDecisionDetails = {
    summary: description || `${title} is an upcoming technology community event.`,
    why_relevant: virtual
      ? "Relevant technology learning and community access that is available online."
      : "Relevant in-person UAE technology learning and networking.",
    source_platform: "Official GDG page",
    official_source_url: sourceUrl,
    // Guest sign-in is an access setting. Availability needs its own evidence.
    listing_status: registrationStatus,
    evidence_level: "official",
    cost: registration,
    location,
    format: virtual ? "Online" : "In person",
    eligibility: "Not stated on the official event page",
    restrictions: "Nationality, residency, age, and student restrictions are not stated",
    access,
    commitment: dateConflict ? "Confirm the event date with the organizer" : end ? `Runs from ${startValue} to ${end}` : `Starts ${startValue}; end time not stated`,
    benefits: ["Technical learning", "Community networking"],
    uncertainties: [
      "Application or RSVP deadline is not stated",
      ...(registration.toLowerCase().includes("not stated") ? ["Cost is not stated"] : []),
      "Eligibility restrictions are not stated",
      ...(dateConflict ? [dateConflict] : []),
    ],
    recommendation: dateConflict ? "investigate" : "possible_fit",
    fit_score: 76,
    checked_at: checkedAt.toISOString(),
    verification_method: "official_feed",
    event_end_at: dateConflict ? null : end || null,
    event_end_precision: dateConflict || !end ? null : "datetime",
    date_conflict: dateConflict,
  };

  return {
    sourceKey: Number.isSafeInteger(id) ? `gdg:${id}` : `gdg:${sourceUrl}`,
    sourceUrl,
    sourceName,
    name: title,
    organization,
    category,
    sourceText: cleanText(sourceText, 8_000),
    deadlineAt: null,
    deadlineRaw: null,
    deadlinePrecision: null,
    eventAt: dateConflict ? null : start.toISOString(),
    eventRaw: dateConflict ? null : startValue,
    eventPrecision: dateConflict ? null : "datetime",
    nextAction: dateConflict ? "Ask the organizer to confirm the conflicting event dates" : "Open the official page and confirm eligibility and availability",
    notes: cleanText(notes, 4_000),
    decisionDetails,
  };
}

const OPPORTUNITY_SIGNAL = /\b(?:apply|applications?|registration|register|rsvp|open call|now open|join|sign up|tickets?|passes?|internship|apprenticeship|fellowship|accelerator|incubator|mentorship|research program|hackathon|competition|challenge|summit|conference|festival|exhibition|expo|forum|workshop|meetup|bootcamp|scholarship|grant|residency|summer school|exchange program|career fair|demo day|open day|masterclass|seminar)\b|التسجيل|التقديم|سجّل|قدّم|برنامج|تدريب|زمالة|مسرعة|حاضنة|إرشاد|هاكاثون|مسابقة|تحدي|قمة|مؤتمر|مهرجان|معرض|منتدى|ورشة|منحة/i;
const FOCUSED_OPPORTUNITY_RELEVANCE = /\b(?:ai|artificial intelligence|machine learning|computer science|software|developer|coding|programming|cloud computing|aws|azure|robot(?:ics)?|automation|cybersecurity|data science|deep tech|startup|founder|entrepreneur|accelerator|incubator|fellowship|internship|hackathon|devfest|research|space tech|quantum|blockchain)\b|الذكاء الاصطناعي|تعلم الآلة|علوم الحاسوب|البرمجيات|البرمجة|الحوسبة السحابية|الروبوتات|الأمن السيبراني|شركة ناشئة|بحث|هاكاثون/i;
const CLOSED_SIGNAL = /\b(?:applications?|registration|submissions?)\b[^\n.!?]{0,180}\b(?:(?:is|are|have)\s+)?(?:(?:currently|now|temporarily)\s+)?(?:closed|over|ended)\b|\bno longer accepting\b|\bdeadline has passed\b|\bapplications? ended\b|انتهى التسجيل|التسجيل مغلق|انتهى التقديم|إغلاق باب التقديم/i;
const FINISHED_SIGNAL = /\b(?:event has ended|program has ended|successfully concluded|that(?:'s| is) a wrap|we were thrilled to host|highlights from|recap of|completion post)\b/i;
const CANCELLED_SIGNAL = /\b(?:event|program|competition|hackathon)\s+(?:was|is|has been)\s+cancelled\b/i;
const NOT_OPEN_SIGNAL = /\b(?:applications?|registration)\s+(?:will\s+)?open(?:s)?\s+(?:on|soon)\b|\bcoming soon\b/i;
const OPEN_SIGNAL = /\b(?:applications?|registrations?|submissions?)\s+(?:(?:are|is)\s+)?(?:(?:now|currently)\s+)?open\b|\bapply now\b|\bapply today\b|\bregister now\b|\bon.?site registration\b|\bsign up\b|\bstart application\b|\bsubmit your application\b|\bnow accepting\b|\bcurrently accepting applications\b|\bget tickets?\b|\b(?:tickets?|passes?)\s+(?:(?:are|is)\s+)?(?:(?:now|currently)\s+)?available\b|\bbuy (?:a )?pass\b|\bbook (?:your|a) (?:ticket|pass)\b|\bsecure your ticket\b|\breserve your spot\b|\brsvp\b|التسجيل مفتوح|فتح باب التسجيل|التقديم مفتوح|فتح باب التقديم|سجّل الآن|قدم الآن/i;
const DO_NOT_TRACK_SIGNAL = /(?:\bhub71\s*(?:\+|plus)?\s*(?:digital assets|life sciences)\b|\bhpp global 2027\b|\bexploring (?:the )?human and planetary microbiome at scale\b|\b2026 human cell atlas middle east symposium(?: and workshop)?\b|\bnabat terrapod(?: ai)? challenge\b|\/program\/hub71-plus-(?:digital-assets|life-sciences)\b|\bnabat-terrapod\b)/i;
const UAE_ACCESS = /\b(?:uae|united arab emirates|abu dhabi|dubai|sharjah|ajman|fujairah|ras al khaimah|umm al quwain|al ain|dubai internet city|expo city)\b|الإمارات|أبو\s?ظبي|دبي|الشارقة|عجمان|الفجيرة|رأس الخيمة|أم القيوين|العين/i;
const REMOTE_ACCESS = /\b(?:remote|online|virtual|worldwide|global applicants?|open internationally|anywhere in the world)\b/i;
const MEANINGFUL_AFFILIATION = /\b(?:mentor(?:ship|ing)?|cohort|fellowship|research|team|incubator|accelerator|internship|apprenticeship|grant|funding|sponsor(?:ed|ship)?|travel support|community|networking|reference|portfolio|demo day|residency)\b/i;
const COMPLETION_OR_NEWS = /\b(?:cve-\d|security bulletin|vulnerability|patch advisory|has completed|successfully completed|graduated from|celebrating our|congratulations to|product update|release notes)\b/i;
const ARTICLE_TITLE = /\b(?:salary|guide|report|news|roundup|landscape|recap|highlights?|launches|announces|shaping the future)\b/i;
const PRIORITY_ORGANIZATION = /\b(?:42 abu dhabi|mbzuai|mohamed bin zayed university|hub71|dubai future foundation|dubai ai campus|dubai ai week|dubai ai festival|difc|dubai world trade centre|dwtc|adnec|dubai chambers?|dubai chamber for digital economy|gdg (?:abu dhabi|dubai|sharjah)|uae robotics and automation society|technology innovation institute|g42|core42|khalifa university|nyu abu dhabi|uae university|american university of sharjah|startad|sheraa|in5|difc innovation hub|microsoft reactor|aws user group)\b/i;
const SCHOOL_ONLY = /\b(?:kindergarten|KG\s*[1-2]|grades?\s*[1-9](?:\s*[-–]\s*1[0-2])?|primary school|secondary school|school students?|young learners?)\b/i;

export function isClearlyClosedOpportunity(value: unknown): boolean {
  return CLOSED_SIGNAL.test(cleanText(value, 12_000));
}

/** Explicit decisions from Yusuf. These items stay suppressed until he changes the list. */
export function isDoNotTrackOpportunity(name: unknown, sourceUrl: unknown = ""): boolean {
  return DO_NOT_TRACK_SIGNAL.test(`${cleanText(name, 500)}\n${cleanText(sourceUrl, 2_000)}`);
}

/**
 * A reused official URL may represent a rescheduled or new annual edition.
 * Refresh only when the new verified date moved forward or a listing reopened.
 */
export function shouldRefreshPreviouslySeenCandidate(
  existing: ExistingDiscoveryCandidateSnapshot,
  candidate: DiscoveryCandidateInput,
  checkedAt = new Date(),
): boolean {
  if (existing.status === "saved" || existing.opportunityId) return false;
  if (existing.status === "dismissed") return false;
  if (/removed from the master tracker by Yusuf/i.test(existing.errorMessage ?? "")) return false;
  if (candidate.decisionDetails.evidence_level !== "official") return false;

  const currentDateValue = candidate.eventAt ?? candidate.deadlineAt;
  if (!currentDateValue) return false;
  const currentDate = new Date(currentDateValue);
  if (!Number.isFinite(currentDate.getTime()) || currentDate < checkedAt) return false;

  const previousDateValue = existing.eventAt ?? existing.deadlineAt;
  const previousDate = previousDateValue ? new Date(previousDateValue) : null;
  const movedForward = Boolean(
    previousDate && Number.isFinite(previousDate.getTime()) &&
      currentDate.getTime() - previousDate.getTime() >= 6 * 60 * 60 * 1_000,
  );
  const reopened = candidate.decisionDetails.listing_status === "open" &&
    ["closed", "finished", "not_open_yet"].includes(existing.listingStatus ?? "");

  if (existing.status === "expired") return !previousDateValue || movedForward || reopened;
  return ["sent", "dismissed", "failed", "unknown"].includes(existing.status) && (movedForward || reopened);
}

export function discoveryCandidateIdentityKey(
  name: unknown,
  eventAt: string | null = null,
  deadlineAt: string | null = null,
): string {
  const simpleName = cleanText(name, 240)
    .split(/\s*[|•]\s*/u, 1)[0]
    .replace(/^(?:register(?: now)?(?: for)?|apply(?: now)?(?: for)?|get tickets?(?: for)?|buy (?:a )?pass(?: for)?|join|about us\s*[-–—:]|about)\s+/i, "")
    .replace(/\b20\d{2}\b/g, "");
  const date = (eventAt ?? deadlineAt ?? "").slice(0, 10);
  return `${normalizeKey(simpleName)}|${date}`;
}

export function hasFocusedOpportunityRelevance(name: unknown, description: unknown): boolean {
  const withoutLinks = `${cleanText(name, 300)}\n${cleanText(description, 8_000)}`
    .replace(/\bhttps?:\/\/\S+|\bwww[.]\S+/gi, " ");
  return FOCUSED_OPPORTUNITY_RELEVANCE.test(withoutLinks);
}
const AGGREGATOR_HOSTS = new Set(["devpost.com", "meetup.com", "eventbrite.com", "f6s.com", "lu.ma", "luma.com", "hackathons.ae", "cyberelites.ae"]);

// Match role detail pages only. A careers directory can contain many unrelated
// locations, dates and requirements, even on the employer's own website.
const PLACEMENT_TITLE = /\b(?:interns?|internships?|apprentices?|apprenticeships?|fellows?|fellowships?|graduate trainees?)\b/i;
export const ELEVENLABS_PLACEMENTS: DirectListingSource = {
  key: "elevenlabs-placements",
  name: "ElevenLabs placements",
  organization: "ElevenLabs",
  url: "https://elevenlabs.io/careers/positions",
  allowedHosts: ["elevenlabs.io"],
  pathPattern: /^\/careers\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/[a-z0-9-]+\/?$/i,
  anchorTextPattern: PLACEMENT_TITLE,
  maximumLinks: 4,
};
const KNOWN_OFFICIAL_HOSTS = new Set([
  "42abudhabi.ae",
  "mbzuai.ac.ae",
  "ai-nexus.mbzuai.ac.ae",
  "hub71.com",
  "www.dubaifuture.ae",
  "dubaifuture.ae",
  "gdg.community.dev",
  "amazon.com",
  "gitex.com",
  "aieverythingglobal.com",
  "stevensinitiative.org",
  "tii.ae",
  "g42.ai",
  "core42.ai",
  "ku.ac.ae",
  "nyu.edu",
  "uaeu.ac.ae",
  "aus.edu",
  "startad.ae",
  "sheraa.com",
  "in5.ae",
  "difc.com",
  "microsoft.com",
  "google.com",
  "amazon.jobs",
  "atrc.ae",
  "mbrif.ae",
  "adgm.com",
  "dubaichambers.com",
  "dubaiaifestival.com",
  "dubaiaicampus.com",
  "dwtc.com",
  "adnec.ae",
  "expocitydubai.com",
  "globalaishow.com",
  "nasaspaceapps.ae",
  "itu.int",
  "odoo.com",
  "volunteers.ae",
  "regulationinnovation.org",
  "digitransformationsummit.com",
]);

const DATE_FRAGMENT = String.raw`(?:\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}(?::\d{2})?(?:\s*(?:am|pm))?)?|\d{1,2}[\/-]\d{1,2}[\/-]\d{4}(?:\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4}(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?[,]?\s+\d{4}(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?)`;

export function opportunitySearchQueries(checkedAt = new Date()): OpportunitySearchQuery[] {
  const year = Number(dubaiDateString(checkedAt).slice(0, 4));
  const years = `(${year} OR ${year + 1})`;
  const topics = `(AI OR "artificial intelligence" OR software OR robotics OR cloud OR cybersecurity OR data OR "deep tech" OR startup)`;
  const uae = `(UAE OR Dubai OR "Abu Dhabi" OR Sharjah OR "Al Ain" OR Ajman OR "Ras Al Khaimah")`;
  const searches: OpportunitySearchQuery[] = [
    {
      key: "uae-programs-internships",
      query: `${uae} ${topics} (internship OR apprenticeship OR fellowship OR accelerator OR mentorship OR residency OR "student program" OR "applications open") ${years}`,
    },
    {
      key: "uae-events",
      query: `${uae} ${topics} (conference OR summit OR festival OR exhibition OR expo OR forum OR workshop OR meetup OR seminar OR masterclass OR "career fair" OR "demo day" OR "registration open") ${years}`,
    },
    {
      key: "uae-build-challenges",
      query: `${uae} ${topics} (hackathon OR competition OR challenge OR buildathon OR ideathon OR datathon) (apply OR register OR join) ${years}`,
    },
    {
      key: "uae-startup-research",
      query: `${uae} ${topics} (research OR incubator OR grant OR funding OR "open call") ${years}`,
    },
    {
      key: "priority-organizations",
      query: `("42 Abu Dhabi" OR MBZUAI OR Hub71 OR ATRC OR TII OR G42 OR "Dubai Future Foundation" OR "Dubai AI Campus" OR DIFC OR DWTC OR ADNEC OR "Dubai Chambers" OR MBRIF OR "UAE Space Agency" OR "NASA Space Apps" OR "AI for Good" OR Odoo) (apply OR register OR program OR event OR festival OR internship OR challenge) ${years}`,
    },
    {
      key: "linkedin-public-posts",
      query: `site:linkedin.com/posts ${uae} ${topics} (internship OR program OR hackathon OR event OR fellowship OR "open call")`,
      freshness: "pm",
    },
    {
      key: "x-public-posts",
      query: `(site:x.com OR site:twitter.com) ${uae} ${topics} (apply OR register OR internship OR hackathon OR program)`,
      freshness: "pm",
    },
    {
      key: "instagram-public-posts",
      query: `site:instagram.com ${uae} ${topics} (apply OR register OR internship OR hackathon OR program OR event)`,
      freshness: "pm",
    },
    {
      key: "opportunity-platforms",
      query: `(site:devpost.com OR site:meetup.com OR site:eventbrite.com OR site:f6s.com OR site:lu.ma OR site:hackathons.ae OR site:nasaspaceapps.ae OR site:aiforgood.itu.int OR site:challengeon.atrc.ae OR site:dubaiaifestival.com OR site:globalaishow.com OR site:odoo.com OR site:regulationinnovation.org) ${uae} ${topics} (apply OR register OR tickets OR event OR festival) ${years}`,
    },
    {
      key: "global-accessible",
      query: `${topics} (remote OR worldwide OR "open internationally" OR "sponsored travel") (internship OR fellowship OR hackathon OR program OR "summer school" OR exchange) (apply OR "applications open") ${years}`,
    },
    {
      key: "uae-universities-research",
      query: `(MBZUAI OR "Khalifa University" OR "NYU Abu Dhabi" OR UAEU OR "American University of Sharjah") ${topics} (research OR internship OR fellowship OR lab OR program OR event) (apply OR register OR "open call") ${years}`,
    },
    {
      key: "uae-innovation-hubs",
      query: `(Hub71 OR startAD OR Sheraa OR in5 OR "DIFC Innovation Hub" OR "Dubai AI Campus" OR MBRIF OR ADGM OR "Dubai Chambers" OR DWTC OR ADNEC OR "Technology Innovation Institute") (accelerator OR incubator OR grant OR challenge OR fellowship OR event OR festival OR exhibition OR "open call") ${years}`,
    },
    {
      key: "uae-tech-communities",
      query: `("GDG Dubai" OR "GDG Abu Dhabi" OR "GDG Sharjah" OR "AWS User Group" OR "Microsoft Reactor" OR "IEEE UAE" OR "UAE Robotics") (meetup OR workshop OR conference OR hackathon OR program) ${years}`,
    },
    {
      key: "uae-early-career",
      query: `${uae} ${topics} (internship OR apprenticeship OR placement OR "graduate program" OR "early career" OR trainee OR fellowship) (apply OR "applications open") ${years}`,
    },
    {
      key: "uae-arabic-opportunities",
      query: `(الإمارات OR دبي OR "أبو ظبي" OR الشارقة OR عجمان) ("الذكاء الاصطناعي" OR الروبوتات OR البرمجة OR التقنية OR الابتكار) (التسجيل OR التقديم OR برنامج OR تدريب OR هاكاثون OR مسابقة OR ورشة OR مؤتمر) ${years}`,
      searchLanguage: "ar",
    },
  ];
  // Morning covers all broad topics. In the evening, use three overlapping
  // slots for narrower searches that small organisers and employers can rank in.
  const rotation = opportunitySearchPage(checkedAt);
  if (rotation === 0) return searches;
  const focused = [
    [
      ["employer-placements", '(site:elevenlabs.io OR site:g42.ai OR site:core42.ai) (internship OR apprentice OR fellowship) (UAE OR remote OR worldwide)'],
      ["builder-meetups", '(site:luma.com OR site:lu.ma OR site:meetup.com) (Dubai OR "Abu Dhabi" OR Sharjah) (AI OR robotics OR cloud) (builders OR workshop OR meetup)'],
      ["university-labs", '(site:mbzuai.ac.ae OR site:ku.ac.ae OR site:nyu.edu) (research internship OR visiting student OR research assistantship) (Dubai OR "Abu Dhabi" OR UAE)'],
    ],
    [
      ["startup-cohorts", '(site:hub71.com OR site:sheraa.com OR site:startad.ae) (founders OR startup) (cohort OR accelerator OR mentorship) apply'],
      ["robotics-teams", '(Dubai OR "Abu Dhabi" OR Sharjah) (robotics OR automation) ("call for teams" OR challenge OR workshop OR "open call")'],
      ["sponsored-research", '(software OR robotics OR AI) (fellowship OR "summer school") ("travel support" OR "fully funded") (international OR worldwide)'],
    ],
    [
      ["official-challenges", '(site:atrc.ae OR site:dubaifuture.ae OR site:devpost.com) (AI OR robotics OR cloud) (hackathon OR challenge) (Dubai OR UAE OR worldwide)'],
      ["uae-partner-events", '("42 Abu Dhabi" OR "GDG Sharjah" OR "GDG Dubai" OR "GDG Abu Dhabi") (partner OR workshop OR hackathon OR register)'],
      ["open-source-mentors", '(software OR AI) ("open source" OR robotics) (mentorship OR fellowship) (remote OR worldwide) apply'],
    ],
  ][rotation - 1];
  const rotatingKeys = ["uae-early-career", "uae-innovation-hubs", "uae-startup-research"];
  return [
    ...searches.filter((search) => !rotatingKeys.includes(search.key)),
    ...focused.map(([key, query]) => ({ key, query, freshness: "pm" as const })),
  ];
}

export function opportunitySearchPage(checkedAt = new Date()): 0 | 1 | 2 | 3 {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Dubai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(checkedAt);
  const value = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const dubaiHour = value("hour");
  if (dubaiHour < 12) return 0;
  const dayIndex = Math.floor(Date.UTC(value("year"), value("month") - 1, value("day")) / 86_400_000);
  return (1 + ((dayIndex + 2) % 3)) as 1 | 2 | 3;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function htmlAttribute(tag: string, name: string): string {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`\\b${escapedName}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i").exec(tag);
  return match ? decodeHtml(match[2]).trim() : "";
}

export function directListingLinks(html: string, source: DirectListingSource, checkedAt = new Date()): string[] {
  const output = new Set<string>();
  const sourceUrl = new URL(source.url);
  const listingUrl = canonicalizeUrl(source.url);
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const rawHref = htmlAttribute(match[1], "href");
    const anchorText = plainText(match[2], 500);
    if (!rawHref || (source.anchorTextPattern && !source.anchorTextPattern.test(anchorText))) continue;
    let resolved: URL;
    try {
      resolved = new URL(rawHref, sourceUrl);
    } catch {
      continue;
    }
    if (resolved.protocol !== "https:" || resolved.username || resolved.password) continue;
    const host = resolved.hostname.toLowerCase();
    if (!source.allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) continue;
    if (!source.pathPattern.test(resolved.pathname)) continue;
    const canonical = canonicalizeUrl(resolved.toString());
    if (!canonical || canonical === listingUrl) continue;
    output.add(canonical);
  }
  const links = [...output];
  if (links.length <= source.maximumLinks) return links;

  // Revisit the first listings on each run while the remaining slots move
  // through the calendar. Dubai is UTC+4 year-round.
  const pinned = Math.floor(source.maximumLinks / 2);
  const rotating = source.maximumLinks - pinned;
  const tail = links.slice(pinned);
  const hour = 60 * 60 * 1_000;
  const slot = Math.floor((checkedAt.getTime() + 4 * hour) / (12 * hour));
  const start = (slot * rotating) % tail.length;
  return [...links.slice(0, pinned), ...Array.from({ length: rotating }, (_, i) => tail[(start + i) % tail.length])];
}

export function candidateFromOfficialPageHtml(
  html: string,
  sourceUrl: string,
  sourceKey: string,
  sourceName: string,
  organization: string,
  checkedAt = new Date(),
): DiscoveryCandidateInput | null {
  if (new URL(sourceUrl).hostname === "gdg.community.dev" && html.includes("__NEXT_DATA__")) {
    return gdgCandidateFromEventPage(html, sourceName, checkedAt);
  }
  if (new URL(sourceUrl).hostname === "ai-nexus.mbzuai.ac.ae" && new URL(sourceUrl).searchParams.has("panel")) {
    const panel = new URL(sourceUrl).searchParams.get("panel");
    return aiNexusCandidatesFromPage(html, checkedAt).find((candidate) => candidate.name === panel) ?? null;
  }
  if (!isOpportunityDetailUrl(sourceUrl)) return null;
  const page = extractOpportunityPage(html, sourceUrl);
  const title = page.title;
  const description = page.summary;
  if (!title || !description) return null;
  if (!hasFocusedOpportunityRelevance(title, `${description}\n${page.text.slice(0, 1_600)}`)) return null;
  const candidate = candidateFromBraveResult({
    title,
    url: sourceUrl,
    description,
    page_text: page.text,
    profile: { long_name: organization },
    deep_results: { schemas: page.schemas },
  }, checkedAt, true);
  if (!candidate) return null;
  candidate.sourceKey = `direct:${sourceKey}:${candidate.sourceUrl}`;
  candidate.sourceName = sourceName;
  candidate.organization = organization;
  candidate.decisionDetails.verification_method = "direct_page";
  candidate.decisionDetails.source_platform = `Official ${sourceName} page`;
  candidate.decisionDetails.official_source_url = candidate.sourceUrl;
  candidate.notes = notesFromDecision(candidate.decisionDetails);
  return candidate;
}

export function aiNexusCandidatesFromPage(
  html: string,
  checkedAt = new Date(),
): DiscoveryCandidateInput[] {
  const candidates: DiscoveryCandidateInput[] = [];
  const seen = new Set<string>();
  const eventPattern = /<div\s+class=["'][^"']*event-deets-grid[^"']*["'][^>]*>\s*<a\b([^>]*)>([\s\S]*?)<\/a>\s*<div[^>]*>([\s\S]*?)<\/div>\s*<div\s+class=["'][^"']*location-cell[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<div[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
  for (const match of html.matchAll(eventPattern)) {
    const anchorAttributes = match[1];
    if (htmlAttribute(anchorAttributes, "data-tab").toLowerCase() !== "upcoming") continue;
    const target = htmlAttribute(anchorAttributes, "data-target");
    const title = plainText(match[2], 180);
    const rawDate = plainText(match[3], 120);
    const location = plainText(match[4], 240);
    const statusText = plainText(match[5], 100);
    if (!target || !title || seen.has(title.toLowerCase()) || !/registration open/i.test(statusText)) continue;
    const eventDate = firstListedDate(rawDate, checkedAt);
    if (!eventDate || new Date(eventDate.at) < checkedAt) continue;
    seen.add(title.toLowerCase());

    const panelText = opportunityPanelText(html, target);
    const summary = sentenceWith(panelText, /(?=.{45})\b(?:symposium|workshop|conference|research|security|artificial intelligence|AI)\b/i, 700) ||
      `${title} is an upcoming MBZUAI event in Abu Dhabi.`;
    const sourceUrl = canonicalizeUrl(`https://ai-nexus.mbzuai.ac.ae/?panel=${encodeURIComponent(title)}`)!;
    const details: OpportunityDecisionDetails = {
      summary,
      why_relevant: "Direct access to MBZUAI researchers, technical learning, and credible in-person connections in Abu Dhabi.",
      source_platform: "Official MBZUAI AI Nexus page",
      official_source_url: sourceUrl,
      listing_status: "open",
      evidence_level: "official",
      cost: "Not stated",
      location: location || "MBZUAI, Abu Dhabi, UAE",
      format: "In person",
      eligibility: "Not stated on the event listing",
      restrictions: "Nationality, residency, student, age, and experience restrictions are not stated",
      access: "Public registration appears open",
      commitment: rawDate,
      benefits: ["Research exposure", "Technical learning", "Credible networking"],
      uncertainties: ["Registration deadline is not stated", "Cost is not stated", "Eligibility restrictions are not stated"],
      recommendation: "strong_fit",
      fit_score: 88,
      checked_at: checkedAt.toISOString(),
      verification_method: "official_feed",
    };
    const sourceText = [title, rawDate, location, statusText, summary].filter(Boolean).join("\n");
    candidates.push({
      sourceKey: `direct:mbzuai-ai-nexus:${target}`,
      sourceUrl,
      sourceName: "MBZUAI AI Nexus",
      name: title,
      organization: "MBZUAI",
      category: "event",
      sourceText: cleanText(sourceText, 8_000),
      deadlineAt: null,
      deadlineRaw: null,
      deadlinePrecision: null,
      eventAt: eventDate.at,
      eventRaw: rawDate,
      eventPrecision: eventDate.precision,
      nextAction: "Open the official page and register if the event fits your schedule",
      notes: notesFromDecision(details),
      decisionDetails: details,
    });
  }
  return candidates;
}

export function challengeOnCandidatesFromApi(
  payload: ChallengeOnApiResponse,
  checkedAt = new Date(),
): DiscoveryCandidateInput[] {
  const includedNames = new Map<string, string>();
  for (const item of payload.included ?? []) {
    const id = cleanText(item.id, 80);
    const type = cleanText(item.type, 80);
    const name = cleanText(item.attributes?.name, 160);
    if (id && type && name) includedNames.set(`${type}:${id}`, name);
  }

  const output: DiscoveryCandidateInput[] = [];
  for (const item of payload.data ?? []) {
    const attributes = item.attributes ?? {};
    const name = cleanText(attributes.name, 180);
    const slug = cleanText(attributes.slug, 160);
    const summary = cleanText(attributes.summary, 700);
    const organization = cleanText(attributes.client, 160) || "ATRC / ASPIRE";
    const status = cleanText(attributes.status, 80).toLowerCase();
    const deadlineRaw = cleanText(
      attributes.create_or_join_team_allowed_until ?? attributes.current_deadline,
      120,
    );
    const deadline = new Date(deadlineRaw);
    const combined = `${name}\n${summary}\n${organization}`;
    if (!name || !slug || !Number.isFinite(deadline.getTime()) || deadline <= checkedAt) continue;
    if (!/open|progress/.test(status) || SCHOOL_ONLY.test(combined) || !RELEVANT_TECH.test(combined)) continue;

    const communityData = objectValue(item.relationships?.communities)?.data;
    const communityItems = Array.isArray(communityData)
      ? communityData as unknown[]
      : [];
    const communities = communityItems.map((value) => {
      const record = objectValue(value);
      return includedNames.get(`${cleanText(record?.type, 80)}:${cleanText(record?.id, 80)}`) ?? "";
    }).filter(Boolean);
    const awards = cleanText(attributes.awards_catchline, 500);
    const sourceUrl = canonicalizeUrl(`https://challengeon.atrc.ae/en/challenges/${slug}`)!;
    const eligibility = communities.length > 0 ? `Listed for: ${communities.join(", ")}` : "See the official challenge rules";
    const benefits = [
      ...awards.split(",").map((value) => cleanText(value, 100)).filter(Boolean),
      "Practical challenge experience",
    ].slice(0, 5);
    const fitScore = communities.some((value) => /startup|researcher|student|other/i.test(value)) ? 84 : 78;
    const details: OpportunityDecisionDetails = {
      summary,
      why_relevant: "A current UAE technology challenge with a direct official application route and potential industry exposure.",
      source_platform: "Official ChallengeON API",
      official_source_url: sourceUrl,
      listing_status: "open",
      evidence_level: "official",
      cost: "Not stated",
      location: "UAE / check the challenge rules",
      format: "Not stated",
      eligibility,
      restrictions: "Check the full official rules for age, residency, team, and nationality requirements",
      access: "Public application appears open",
      commitment: "See the official challenge timeline",
      benefits,
      uncertainties: ["Cost is not stated", "Full eligibility and team restrictions require checking"],
      recommendation: recommendationFor(fitScore, "official", "open"),
      fit_score: fitScore,
      checked_at: checkedAt.toISOString(),
      verification_method: "official_feed",
    };
    const id = cleanText(item.id, 80) || slug;
    output.push({
      sourceKey: `direct:challengeon:${id}`,
      sourceUrl,
      sourceName: "ChallengeON by ATRC",
      name,
      organization,
      category: "competition",
      sourceText: cleanText([name, summary, awards, eligibility, `Deadline: ${deadlineRaw}`].join("\n"), 8_000),
      deadlineAt: deadline.toISOString(),
      deadlineRaw,
      deadlinePrecision: "datetime",
      eventAt: null,
      eventRaw: null,
      eventPrecision: null,
      nextAction: "Open the official challenge, verify all rules, and decide whether to apply",
      notes: notesFromDecision(details),
      decisionDetails: details,
    });
  }
  return output;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function strings(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number") return [String(value)];
  if (Array.isArray(value)) return value.flatMap(strings);
  return [];
}

function flattenRecords(value: unknown, maximum = 250): Record<string, unknown>[] {
  const output: Record<string, unknown>[] = [];
  const queue: unknown[] = [value];
  while (queue.length > 0 && output.length < maximum) {
    const current = queue.shift();
    if (Array.isArray(current)) {
      queue.push(...current);
      continue;
    }
    const record = asRecord(current);
    if (!record) continue;
    output.push(record);
    queue.push(...Object.values(record));
  }
  return output;
}

function schemaRecords(result: BraveWebResult): Record<string, unknown>[] {
  const deep = asRecord(result.deep_results);
  return flattenRecords(deep?.schemas ?? []);
}

function schemaTypes(record: Record<string, unknown>): string {
  return strings(record["@type"] ?? record.type).join(" ").toLowerCase();
}

function namedValue(value: unknown): string {
  const direct = strings(value).find(Boolean);
  if (direct) return cleanText(direct, 300);
  const record = asRecord(value);
  return cleanText(record?.name ?? record?.legalName ?? record?.title, 300);
}

function resultText(result: BraveWebResult): string {
  const deep = asRecord(result.deep_results);
  const schemas = deep?.schemas ? JSON.stringify(deep.schemas) : "";
  return cleanSearchText([
    result.title,
    result.description,
    result.page_text,
    ...strings(result.extra_snippets),
    schemas,
  ].filter(Boolean).join("\n"), 12_000);
}

function cleanSearchText(value: unknown, maximumLength: number): string {
  return cleanText(value, maximumLength)
    .replaceAll("&#x27;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll("&nbsp;", " ")
    .replaceAll("\u00e2\u0080\u0094", "—")
    .replaceAll("\u00e2\u0080\u0093", "–")
    .replaceAll("\u00e2\u0080\u0099", "'")
    .replaceAll("â", "—")
    .replaceAll("â", "–")
    .replaceAll("â", "'")
    .replaceAll("â", "'")
    .replaceAll("â¦", "…");
}

function primaryResultText(result: BraveWebResult): string {
  return cleanSearchText([result.title, result.page_text ?? result.description].filter(Boolean).join("\n"), 16_000);
}

export function isOfficialOpportunityUrl(value: string): boolean {
  try { return evidenceLevel(new URL(value), "") === "official"; } catch { return false; }
}

export function isOpportunityDetailUrl(value: string): boolean {
  try {
    return !/\/(?:about(?:-us)?|news|press(?:-releases?)?|blog|media|insights|contact(?:-us)?|privacy|terms|(?:start-?up-)?agenda|speakers?|exhibit(?:ors?)?|sponsor(?:ship)?|purchase[^/]*|book-a-stand)(?:\/|$)/i.test(new URL(value).pathname);
  } catch { return false; }
}

function sourcePlatform(url: URL): string {
  const host = url.hostname.toLowerCase();
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return "LinkedIn";
  if (host === "x.com" || host.endsWith(".x.com") || host === "twitter.com" || host.endsWith(".twitter.com")) return "X";
  if (host === "instagram.com" || host.endsWith(".instagram.com")) return "Instagram";
  if (host.endsWith("devpost.com")) return "Devpost";
  if (host.endsWith("meetup.com")) return "Meetup";
  if (host.endsWith("eventbrite.com")) return "Eventbrite";
  if (host.endsWith("f6s.com")) return "F6S";
  if (host === "lu.ma" || host.endsWith(".lu.ma") || host === "luma.com" || host.endsWith(".luma.com")) return "Luma";
  if (host === "hackathons.ae" || host.endsWith(".hackathons.ae")) return "Hackathons UAE";
  return host.replace(/^www\./, "");
}

function hostMatches(host: string, domains: Set<string>): boolean {
  return [...domains].some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function evidenceLevel(url: URL, organization: string): OpportunityEvidenceLevel {
  const host = url.hostname.toLowerCase();
  if (
    host === "linkedin.com" || host.endsWith(".linkedin.com") ||
    host === "x.com" || host.endsWith(".x.com") ||
    host === "twitter.com" || host.endsWith(".twitter.com") ||
    host === "instagram.com" || host.endsWith(".instagram.com")
  ) return "social_lead";
  if (hostMatches(host, AGGREGATOR_HOSTS)) return "aggregator";
  if (host === "elevenlabs.io") return ELEVENLABS_PLACEMENTS.pathPattern.test(url.pathname) ? "official" : "web_listing";
  if (hostMatches(host, KNOWN_OFFICIAL_HOSTS) || host.endsWith(".gov.ae") || host.endsWith(".ac.ae")) return "official";
  if (!organization) return "web_listing";
  const hostWords = host.replace(/^www\./, "").split(/[.\-_]/).filter((word) => word.length >= 4);
  const organizationWords = organization.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 4);
  return organizationWords.some((word) => hostWords.includes(word)) ? "official" : "web_listing";
}

function listingStatus(text: string): OpportunityListingStatus {
  if (CANCELLED_SIGNAL.test(text)) return "cancelled";
  if (CLOSED_SIGNAL.test(text)) return "closed";
  if (FINISHED_SIGNAL.test(text)) return "finished";
  if (NOT_OPEN_SIGNAL.test(text)) return "not_open_yet";
  if (OPEN_SIGNAL.test(text)) return "open";
  return "unverified";
}

function inferCategory(text: string, schema: Record<string, unknown> | null, title = ""): OpportunityCategory {
  const types = schema ? schemaTypes(schema) : "";
  // The title defines the item. Mentioning an internship or challenge elsewhere
  // (including "does not guarantee an internship") must not change its category.
  if (/\bintern(?:ship)?\b|\bgraduate trainee\b|\bapprentice(?:ship)?\b|تدريب عملي|تدريب داخلي/i.test(title)) return "internship";
  if (/\bhackathon\b|\bbuildathon\b|هاكاثون/i.test(title)) return "hackathon";
  if (/\b(?:course|certificate|certification|training)\b|دورة/i.test(title)) return "course";
  if (/\b(?:programme?|fellowship|accelerator|incubator|scholarship|ecosystem)\b|برنامج|زمالة/i.test(title)) return "program";
  if (/\b(?:workshop|summit|conference|festival|exhibition|expo|forum|meetup|symposium)\b|مؤتمر|ورشة/i.test(title)) return "event";
  if (types.includes("jobposting")) return /intern|apprentice/i.test(title) ? "internship" : "job";
  if (/\bintern(?:ship)?\b|\bgraduate trainee\b|\bapprentice(?:ship)?\b|تدريب عملي|تدريب داخلي/i.test(text.replace(/[^.!?\n]*(?:no |not |doesn.t |without |guarantee)[^.!?\n]*internship[^.!?\n]*/gi, ""))) return "internship";
  if (/\bhackathon\b|\bbuildathon\b|هاكاثون/i.test(text)) return "hackathon";
  if (/\b(?:competition|contest|challenge)\b|مسابقة|تحدي/i.test(title)) return "competition";
  if (types.includes("event") || /\bconference\b|\bsummit\b|\bfestival\b|\bexhibition\b|\bexpo\b|\bforum\b|\bmeetup\b|\bworkshop\b|\btech talk\b|\bnetworking event\b|مؤتمر|قمة|مهرجان|معرض|منتدى|ورشة/i.test(text)) return "event";
  if (/\bcourse\b|\bbootcamp\b|\btraining program\b|دورة|برنامج تدريبي/i.test(text)) return "course";
  if (types.includes("jobposting") || /\bjob opening\b|\bjunior (?:developer|engineer)\b/i.test(text)) return "job";
  return "program";
}

function parseKnownDate(value: unknown): { at: string; raw: string; precision: "date" | "datetime" } | null {
  const raw = cleanText(strings(value)[0], 120);
  if (!raw) return null;
  const parsed = parseDubaiDate(raw, new Date(), "23:59");
  if (parsed) return { at: parsed, raw, precision: datePrecision(raw) };
  if (!/\b\d{4}\b/.test(raw)) return null;
  const direct = new Date(raw);
  if (!Number.isFinite(direct.getTime())) return null;
  return { at: direct.toISOString(), raw, precision: /[T ]\d{1,2}:\d{2}/.test(raw) ? "datetime" : "date" };
}

function labelledDate(
  text: string,
  labels: string,
  defaultTime: string,
): { at: string; raw: string; precision: "date" | "datetime" } | null {
  const match = new RegExp(`(?:${labels})[^\\n.!?]{0,100}?(${DATE_FRAGMENT})`, "i").exec(text) ??
    new RegExp(`(${DATE_FRAGMENT})[^\\n.!?]{0,80}?(?:${labels})`, "i").exec(text);
  if (!match) return null;
  const raw = cleanText(match[1], 120);
  const at = parseDubaiDate(raw, new Date(), defaultTime);
  return at ? { at, raw, precision: datePrecision(raw) } : null;
}

function firstListedDate(
  text: string,
  checkedAt: Date,
): { at: string; raw: string; precision: "date" | "datetime" } | null {
  const possibleDates: string[] = [];
  for (const match of text.matchAll(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})\s*[-–]\s*\d{1,2}(?:st|nd|rd|th)?[,]?\s+(\d{4})\b/gi)) {
    possibleDates.push(`${match[1]} ${match[2]}, ${match[3]}`);
  }
  for (const match of text.matchAll(/\b(\d{1,2})\s*[-–]\s*\d{1,2}\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{4})\b/gi)) {
    possibleDates.push(`${match[1]} ${match[2]} ${match[3]}`);
  }
  for (const match of text.matchAll(new RegExp(DATE_FRAGMENT, "gi"))) possibleDates.push(match[0]);
  for (const possible of possibleDates) {
    const raw = cleanText(possible, 120);
    const at = parseDubaiDate(raw, checkedAt, "23:59");
    if (at) return { at, raw, precision: datePrecision(raw) };
  }
  return null;
}

function eventDateConflict(description: string, start: Date, timezone: string): string | null {
  const match = /\b(?:returning|starts?|takes? place|will be held|happening|scheduled)\s+(?:on\s+)?(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?/i.exec(description);
  if (!match) return null;
  const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  let parts: Intl.DateTimeFormatPart[];
  try { parts = new Intl.DateTimeFormat("en", { timeZone: timezone, day: "numeric", month: "numeric", year: "numeric" }).formatToParts(start); }
  catch { return null; }
  const part = (key: string): number => Number(parts.find((value) => value.type === key)?.value);
  if (part("month") === months.indexOf(match[1].slice(0, 3).toLowerCase()) + 1 && part("day") === Number(match[2])) return null;
  return `Event data: ${part("day")}/${part("month")}/${part("year")}; description: ${match[1]} ${match[2]}. Confirm with the organizer.`;
}

function schemaOrganization(schema: Record<string, unknown> | null): string {
  if (!schema) return "";
  for (const key of ["organizer", "hiringOrganization", "provider", "sponsor"]) {
    const value = namedValue(schema[key]);
    if (value) return value;
  }
  return "";
}

function schemaLocation(schema: Record<string, unknown> | null): string {
  if (!schema) return "";
  const location = schema.location ?? schema.jobLocation ?? schema.applicantLocationRequirements;
  if (typeof location === "string") return cleanText(location, 300);
  const records = flattenRecords(location, 30);
  const parts = records.flatMap((record) => [
    namedValue(record.name),
    typeof record.address === "string" ? record.address : "",
    namedValue(record.streetAddress),
    namedValue(record.addressLocality),
    namedValue(record.addressRegion),
    namedValue(record.addressCountry),
  ]).filter(Boolean);
  return cleanText([...new Set(parts)].join(", "), 300);
}

function hasStructuredUaeVenue(schema: Record<string, unknown>): boolean {
  if (!schemaTypes(schema).includes("event")) return false;
  const places = Array.isArray(schema.location) ? schema.location : [schema.location];
  return places.some((place) => {
    if (typeof place === "string") return UAE_ACCESS.test(place);
    const address = asRecord(place)?.address;
    if (typeof address === "string") return UAE_ACCESS.test(address);
    const fields = asRecord(address);
    if (!fields) return false;
    const country = namedValue(fields.addressCountry);
    if (country) return /^(?:AE|ARE|UAE|United Arab Emirates|الإمارات(?: العربية المتحدة)?)$/i.test(country);
    return UAE_ACCESS.test([namedValue(fields.addressLocality), namedValue(fields.addressRegion)].join(" "));
  });
}

function textLocation(text: string): string {
  const cities = [...text.matchAll(/\b(?:Abu Dhabi|Dubai|Sharjah|Ajman|Fujairah|Ras Al Khaimah|Umm Al Quwain|Al Ain|United Arab Emirates|UAE)\b|الإمارات|أبو\s?ظبي|دبي|الشارقة|عجمان|الفجيرة|رأس الخيمة|أم القيوين|العين/gi)]
    .map((match) => match[0]);
  const explicitVenue = /(?:^|\n)(?:venue|location|where)\s*:?\s*\n([^\n]{3,150})/i.exec(text)?.[1]?.trim();
  if (cities.length > 0) return [...new Set([...(explicitVenue ? [explicitVenue] : []), ...cities.map((city) => city.replace(/^uae$/i, "UAE"))])].slice(0, 3).join(", ");
  if (explicitVenue) return explicitVenue;
  if (REMOTE_ACCESS.test(text)) return "Online / accessible from the UAE";
  return "Not stated";
}

function eventFormat(text: string, schema: Record<string, unknown> | null): string {
  const attendance = cleanText(schema?.eventAttendanceMode, 100);
  if (/mixed|hybrid/i.test(`${attendance} ${text}`)) return "Hybrid";
  if (/online|virtual|remote/i.test(`${attendance} ${text}`)) return "Online";
  if (/offline|in.?person|venue/i.test(`${attendance} ${text}`)) return "In person";
  return "Not stated";
}

function costValue(text: string, schema: Record<string, unknown> | null): string {
  const offers = flattenRecords(schema?.offers, 20);
  for (const offer of offers) {
    const price = cleanText(offer.price ?? offer.lowPrice, 50);
    const currency = cleanText(offer.priceCurrency, 12).toUpperCase();
    if (price) return Number(price) === 0 ? "Free" : `${currency || "Price"} ${price}`;
  }
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const tiers: Array<{ label: string; amount: string }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const amount = /\b(AED|USD|EUR|GBP)\s*([0-9][0-9,.]*)\b/i.exec(line);
    if (!amount || /\b(?:investment|equity|SAFE|grant|prize|in.kind|cash support)\b/i.test(line)) continue;
    const label = line.slice(0, amount.index).replace(/[:\s-]+$/, "") || lines[index - 1] || "";
    if (/\b(?:fee|cost|price|ticket|pass|member|non.member|student|delegate)\b/i.test(label) && label.length < 100) {
      tiers.push({ label, amount: `${amount[1].toUpperCase()} ${amount[2]}` });
    }
  }
  if (tiers.length > 1) {
    return cleanText(tiers.map((tier) => `${tier.label}: ${tier.amount}`).join("; ") +
      (/excluding vat/i.test(text) ? " (excluding VAT)" : ""), 300);
  }
  const normalizedText = cleanText(text, 8_000).replace(/\s+/g, " ");
  const money = /\b(?:cost|fee|price|ticket|pass|registration)\b[^.!?]{0,80}?\b(AED|USD|EUR|GBP)\s*([0-9][0-9,.]*)\b/i.exec(normalizedText) ??
    /\b(AED|USD|EUR|GBP)\s*([0-9][0-9,.]*)\b[^.!?]{0,80}?\b(?:cost|fee|price|ticket|pass|registration)\b/i.exec(normalizedText);
  if (money) return `${money[1].toUpperCase()} ${money[2]}`;
  if (/\bfree (?:entry|admission|registration|event|program|workshop|course)\b|\bno (?:fee|cost)\b/i.test(normalizedText)) return "Free";
  return "Not stated";
}

function sentenceWith(text: string, pattern: RegExp, maximumLength = 350): string {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/).map((value) => cleanText(value, maximumLength));
  return sentences.find((value) => pattern.test(value)) ?? "";
}

// Only suppress a remote listing when a mandatory residence statement names a
// known foreign location. Other residence terms stay visible for Yusuf to check.
const FOREIGN_RESIDENCE = /^(?:the )?(?:US|USA|United States(?: of America)?|UK|United Kingdom|Canada|India|Australia|New Zealand|EU|European Union|EEA|European Economic Area|Europe|Germany|France|Singapore|Saudi Arabia|Qatar|Oman|Bahrain|Kuwait|Egypt|Jordan|Pakistan)$/i;
const FOREIGN_DEMONYM = /^(?:US|USA|UK|American|British|Canadian|Indian|Australian|European|German|French|Singaporean|Saudi|Qatari|Omani|Bahraini|Kuwaiti|Egyptian|Jordanian|Pakistani)$/i;
const FOREIGN_RESIDENCE_ACCESS = "Requires residence outside the UAE";

function remoteResidenceRule(text: string): { evidence: string; foreignOnly: boolean } | null {
  if (!REMOTE_ACCESS.test(text)) return null;
  let uncertain: { evidence: string; foreignOnly: boolean } | null = null;
  for (const sentence of text.split(/\n+|[!?;]\s*|\.(?=\s|$)/)) {
    const evidence = sentence.trim();
    const clause = evidence.replace(/^(?:eligibility|who can apply)\s*:\s*/i, "").trim();
    const named = /^(?:only residents of|(?:(?:open|available) only to|(?:restricted|limited) to) residents of|(?:applicants?|participants?|candidates?|you) (?:must|need to) (?:currently )?(?:live (?:and work )?in|reside in|be based in|be (?:a )?residents? of))\s+(.+?)(?:\s+(?:are eligible|may apply|can apply|only))?$/i.exec(clause)
      ?? /^(?:(?:open|available) to )?residents of (.+?) only$/i.exec(clause);
    const adjective = /^(?:only |(?:(?:open|available) only to|(?:restricted|limited) to) )(.+?) residents(?: may apply| are eligible)?$/i.exec(clause)
      ?? /^(?:(?:open|available) to )?(.+?) residents only$/i.exec(clause);
    if (!named && !adjective) continue;
    const place = (named?.[1] ?? adjective![1]).trim();
    if (UAE_ACCESS.test(place)) continue;
    if ((named ? FOREIGN_RESIDENCE : FOREIGN_DEMONYM).test(place)) return { evidence, foreignOnly: true };
    uncertain ??= { evidence, foreignOnly: false };
  }
  return uncertain;
}

function benefitsFrom(text: string, category: OpportunityCategory): string[] {
  const benefits: string[] = [];
  if (/\bmentor(?:ship|ing|s)?\b/i.test(text)) benefits.push("Mentorship");
  if (/\bteam|collaborat|build|project\b/i.test(text)) benefits.push("Team or project experience");
  if (/\bresearch|lab\b/i.test(text)) benefits.push("Research exposure");
  if (/\baccelerator|incubator|funding|grant|demo day\b/i.test(text)) benefits.push("Startup support or funding");
  if (/\bsponsor(?:ed|ship)? travel|travel support|flights?|accommodation\b/i.test(text)) benefits.push("Possible travel support");
  if (/\bnetwork(?:ing)?|community|meet (?:leaders|founders|engineers)\b/i.test(text)) benefits.push("Credible networking");
  if (/\bstipend|paid|salary\b/i.test(text)) benefits.push("Possible financial support");
  if (category === "internship") benefits.push("Practical work experience");
  if (["hackathon", "competition"].includes(category)) benefits.push("Portfolio and competition experience");
  if (category === "event") benefits.push("Technical learning");
  return [...new Set(benefits)].slice(0, 5);
}

function recommendationFor(
  score: number,
  evidence: OpportunityEvidenceLevel,
  status: OpportunityListingStatus,
): "strong_fit" | "possible_fit" | "investigate" {
  if (score >= 80 && evidence === "official" && status === "open") return "strong_fit";
  if (score >= 62 && !["social_lead", "web_listing"].includes(evidence) && !["closed", "finished", "cancelled"].includes(status)) {
    return "possible_fit";
  }
  return "investigate";
}

function cleanSearchTitle(value: unknown): string {
  return cleanSearchText(value, 220)
    .replace(/^(?:home|homepage)\s*[|–—-]\s*/i, "")
    .replace(/\s*[|–—-]\s*(?:LinkedIn|Instagram|X|Twitter|Eventbrite|Meetup|Devpost)\s*$/i, "")
    .trim();
}

function notesFromDecision(details: OpportunityDecisionDetails): string {
  return cleanText([
    `Summary: ${details.summary}`,
    `Why relevant: ${details.why_relevant}`,
    `Listing status: ${details.listing_status}`,
    `Cost: ${details.cost}`,
    `Location: ${details.location}`,
    `Format: ${details.format}`,
    `Eligibility: ${details.eligibility}`,
    `Restrictions: ${details.restrictions}`,
    `Access: ${details.access}`,
    `Commitment: ${details.commitment}`,
    `Potential value: ${details.benefits.join(", ") || "Not stated"}`,
    `Evidence: ${details.evidence_level}`,
    `Recommendation: ${details.recommendation} (${details.fit_score}/100)`,
    `Uncertainties: ${details.uncertainties.join("; ") || "None found"}`,
    `Date checked: ${dubaiDateString(new Date(details.checked_at))}`,
  ].join("\n"), 4_000);
}

export function candidateFromBraveResult(
  result: BraveWebResult,
  checkedAt = new Date(),
  pageVerified = false,
): DiscoveryCandidateInput | null {
  const sourceUrl = canonicalizeUrl(result.url);
  if (!sourceUrl) return null;
  const url = new URL(sourceUrl);
  if (url.protocol !== "https:" || url.username || url.password) return null;

  const searchTitle = cleanSearchTitle(result.title);
  if (url.hostname === "elevenlabs.io" && (!ELEVENLABS_PLACEMENTS.pathPattern.test(url.pathname) || !PLACEMENT_TITLE.test(searchTitle))) return null;
  const text = resultText(result);
  const primaryText = primaryResultText(result);
  const labelledFactText = cleanSearchText([
    primaryText,
    ...strings(result.extra_snippets).slice(0, 2),
  ].join("\n"), 6_000);
  const records = schemaRecords(result).filter((record) =>
    /event|jobposting|course|educationaloccupationalprogram/.test(schemaTypes(record))
  );
  const title = searchTitle.split(/\s*\|\s*/, 1)[0].toLowerCase();
  const titleMatch = records.find((record) => title && cleanSearchTitle(record.name ?? record.title).toLowerCase() === title);
  const urlMatches = records.filter((record) =>
    typeof record.url === "string" && !record.url.includes("#") && canonicalizeUrl(record.url) === sourceUrl
  );
  const matching = titleMatch ?? (urlMatches.length === 1 ? urlMatches[0] : null);
  const schema = matching ?? (records.length === 1 ? records[0] : null);
  const structuredOrganization = schemaOrganization(schema);
  const platform = sourcePlatform(url);
  const evidence = evidenceLevel(url, structuredOrganization);
  if (ARTICLE_TITLE.test(searchTitle) && evidence !== "official") return null;
  if (!text || !primaryText || COMPLETION_OR_NEWS.test(primaryText) || FINISHED_SIGNAL.test(primaryText) || NON_OPPORTUNITY_LISTING.test(primaryText) || SCHOOL_ONLY.test(primaryText)) return null;
  if (!schema && (!OPPORTUNITY_SIGNAL.test(primaryText) || !RELEVANT_TECH.test(primaryText))) return null;
  // A related event's venue must never establish access to the featured event.
  const hasUaeAccess = UAE_ACCESS.test(primaryText) || Boolean(pageVerified && matching && hasStructuredUaeVenue(matching));
  if (!hasUaeAccess && !REMOTE_ACCESS.test(primaryText) && !PRIORITY_ORGANIZATION.test(primaryText)) return null;

  const schemaStatus = cleanText(schema?.eventStatus, 180);
  const status: OpportunityListingStatus = /EventCancelled/i.test(schemaStatus) ? "cancelled"
    : /EventPostponed/i.test(schemaStatus) ? "not_open_yet" : listingStatus(primaryText);
  if (["closed", "finished", "cancelled"].includes(status)) return null;
  const category = /\/program\//i.test(url.pathname) ? "program" : inferCategory(primaryText, schema, searchTitle);
  const name = cleanSearchText(schema?.name ?? schema?.title, 180) || searchTitle;
  if (!name) return null;

  const deadline = parseKnownDate(schema?.applicationDeadline ?? schema?.validThrough) ??
    labelledDate(labelledFactText, "deadline|apply by|applications? close|submissions? close|closing date|valid through", "23:59");
  const eventDate = parseKnownDate(schema?.startDate) ??
    labelledDate(primaryText, "event date|starts?|date", "23:59") ??
    (["event", "hackathon", "competition"].includes(category)
      ? firstListedDate(`${searchTitle}\n${primaryText}`, checkedAt)
      : null);
  const rangeEnd = /\b(?:\d{1,2})\s*[-–]\s*(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{4})\b/i.exec(primaryText);
  const monthRangeEnd = /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}\s*[-–]\s*(\d{1,2}),?\s+(\d{4})\b/i.exec(primaryText);
  const eventEnd = parseKnownDate(schema?.endDate) ?? (rangeEnd
    ? parseKnownDate(`${rangeEnd[1]} ${rangeEnd[2]} ${rangeEnd[3]}`)
    : monthRangeEnd ? parseKnownDate(`${monthRangeEnd[2]} ${monthRangeEnd[1]} ${monthRangeEnd[3]}`) : null);
  if (deadline && new Date(deadline.at) < checkedAt) return null;
  if (eventDate && new Date(eventEnd?.at ?? eventDate.at) < checkedAt) return null;

  const profile = asRecord(result.profile);
  const organization = cleanSearchText(
    structuredOrganization || (evidence === "official" ? profile?.long_name || profile?.name : ""),
    160,
  );
  const summary = cleanSearchText(result.description || strings(result.extra_snippets)[0], 700) ||
    "The search result did not provide a usable description.";
  const benefits = benefitsFrom(primaryText, category);
  const location = schemaLocation(schema) || textLocation(primaryText);
  const eligibility = sentenceWith(labelledFactText, /\b(?:eligib\w*|who can apply|open to|applicants? must|participants? must)\b/i) || "Not stated";
  const restrictions = sentenceWith(
    `${primaryText}\n${eligibility === "Not stated" ? "" : eligibility}`,
    /\b(?:nationality|citizens?|residents?|residency|students?|graduates?|age|years? old|experience required|c-?level|senior executives?|investors? only|subject to (?:internal )?approval)\b/i,
  ) || "Not stated";
  const restrictedPasses = [...primaryText.matchAll(/\b(guest|investor|student|vip) pass\b([^]*?)(?=\b(?:guest|investor|student|vip|event|premium networking) pass\b|$)/gi)]
    .map((match) => {
      const rule = sentenceWith(match[2], /\bfor .+only\b|subject to .*approval/i, 180);
      return rule ? `${match[1]} pass: ${rule}` : "";
    }).filter(Boolean);
  const commitment = sentenceWith(primaryText, /\b(?:weeks?|months?|hours? per week|full.?time|part.?time|duration|runs? from)\b/i) || "Not stated";
  const residenceRule = remoteResidenceRule(primaryText);
  const access = residenceRule?.foreignOnly
    ? FOREIGN_RESIDENCE_ACCESS
    : /\binvite.?only\b/i.test(text)
    ? "Invite only"
    : /\breferral required\b/i.test(text)
    ? "Referral required"
    : eligibility !== "Not stated"
    ? "Eligibility gated"
    : status === "open"
    ? "Public application or registration appears open"
    : "Unclear";
  const cost = costValue(primaryText, schema);
  const themes = [
    /\bartificial intelligence|\bai\b|machine learning/i.test(primaryText) ? "applied AI" : "",
    /\brobot(?:ics)?|automation\b/i.test(primaryText) ? "robotics or automation" : "",
    /\bsoftware|developer|coding|programming\b/i.test(primaryText) ? "software" : "",
    /\bcloud|aws|azure|google cloud\b/i.test(primaryText) ? "cloud" : "",
    /\bstartup|founder|entrepreneur\b/i.test(primaryText) ? "startups" : "",
  ].filter(Boolean);
  const whyRelevant = themes.length > 0
    ? `Matches Yusuf's ${themes.slice(0, 3).join(", ")} direction${benefits.length ? ` and may provide ${benefits.slice(0, 2).join(" and ").toLowerCase()}` : ""}.`
    : "Potentially useful UAE-accessible technical affiliation; the exact fit needs checking.";

  let fitScore = 42;
  if (RELEVANT_TECH.test(primaryText)) fitScore += 12;
  if (hasUaeAccess || REMOTE_ACCESS.test(primaryText)) fitScore += 10;
  if (MEANINGFUL_AFFILIATION.test(primaryText)) fitScore += 14;
  if (PRIORITY_ORGANIZATION.test(primaryText)) fitScore += 10;
  if (status === "open") fitScore += 6;
  if (evidence === "official") fitScore += 6;
  if (evidence === "social_lead") fitScore -= 8;
  if (status === "unverified") fitScore -= 4;
  fitScore = Math.max(0, Math.min(100, fitScore));

  const uncertainties = [
    ...(status === "unverified" ? ["Current application or registration status is not confirmed"] : []),
    ...(!deadline ? ["Exact deadline is not stated"] : []),
    ...(cost === "Not stated" ? ["Cost is not stated"] : []),
    ...(eligibility === "Not stated" ? ["Eligibility is not stated"] : []),
    ...(restrictions === "Not stated" ? ["Nationality, residency, student, age, or experience restrictions are not stated"] : []),
    ...(["social_lead", "web_listing"].includes(evidence) ? ["An official application or registration page was not confirmed from this result"] : []),
  ];
  const recommendation = residenceRule || (evidence === "official" && !pageVerified)
    ? "investigate" : recommendationFor(fitScore, evidence, status);
  const checkedIso = checkedAt.toISOString();
  const decisionDetails: OpportunityDecisionDetails = {
    summary,
    why_relevant: whyRelevant,
    source_platform: platform,
    official_source_url: evidence === "official" ? sourceUrl : null,
    listing_status: status,
    evidence_level: evidence,
    cost,
    location,
    format: eventFormat(text, schema),
    eligibility,
    restrictions: residenceRule?.evidence ?? (restrictedPasses.length ? restrictedPasses.join("; ") : restrictions),
    access,
    commitment,
    benefits,
    uncertainties,
    recommendation,
    fit_score: fitScore,
    checked_at: checkedIso,
    verification_method: pageVerified ? "direct_page" : "search_snippet",
    event_end_at: eventEnd?.at ?? null,
    event_end_precision: eventEnd?.precision ?? null,
  };
  const nextAction = ["social_lead", "web_listing"].includes(evidence)
    ? "Find and verify the official application or registration page before acting"
    : status === "open"
    ? "Open the official page and decide whether to apply or register"
    : "Open the source and confirm that applications or registration are currently open";

  return {
    sourceKey: `brave:${sourceUrl}`,
    sourceUrl,
    sourceName: `Brave Search · ${platform}`,
    name,
    organization: organization || "Not stated",
    category,
    sourceText: cleanText(text, 8_000),
    deadlineAt: deadline?.at ?? null,
    deadlineRaw: deadline?.raw ?? null,
    deadlinePrecision: deadline?.precision ?? null,
    eventAt: eventDate?.at ?? null,
    eventRaw: eventDate?.raw ?? null,
    eventPrecision: eventDate?.precision ?? null,
    nextAction,
    notes: notesFromDecision(decisionDetails),
    decisionDetails,
  };
}

export function shouldNotifyDiscoveryCandidate(
  candidate: DiscoveryCandidateInput,
  checkedAt = new Date(),
): boolean {
  if (isDoNotTrackOpportunity(candidate.name, candidate.sourceUrl)) return false;
  const details = candidate.decisionDetails;
  if (!hasFocusedOpportunityRelevance(candidate.name, candidate.sourceText)) return false;
  if (candidate.category === "course" && !/\b(?:selective|cohort|mentor(?:ship)?|fellowship|project teams?|research placement|sponsored travel)\b/i.test(candidate.sourceText)) return false;
  if (["closed", "finished", "cancelled", "not_open_yet"].includes(details.listing_status)) return false;
  if (/invite only|referral required/i.test(details.access)) return false;
  if (details.access === FOREIGN_RESIDENCE_ACCESS) return false;
  if (details.evidence_level === "web_listing") return false;
  if (details.evidence_level === "official" && !["direct_page", "official_feed"].includes(details.verification_method ?? "")) return false;
  if (candidate.deadlineAt && new Date(candidate.deadlineAt) < checkedAt) return false;
  if (candidate.eventAt && new Date(details.event_end_at ?? candidate.eventAt) < checkedAt) return false;
  if (details.evidence_level === "official" && details.listing_status === "open") return true;
  const deadlineIsFuture = candidate.deadlineAt ? new Date(candidate.deadlineAt) >= checkedAt : false;
  const eventIsFuture = candidate.eventAt ? new Date(details.event_end_at ?? candidate.eventAt) >= checkedAt : false;
  if (!deadlineIsFuture && !eventIsFuture) return false;
  if (details.evidence_level === "official") return true;
  if (details.listing_status !== "open") return false;
  if (details.evidence_level === "aggregator") return true;
  return details.evidence_level === "social_lead" && details.fit_score >= 60;
}
