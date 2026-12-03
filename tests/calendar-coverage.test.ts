import assert from "node:assert/strict";
import test from "node:test";
import {
  candidateFromOfficialPageHtml,
  directListingLinks,
  type DirectListingSource,
  shouldNotifyDiscoveryCandidate,
} from "../supabase/functions/_shared/discovery.ts";

const calendar: DirectListingSource = {
  key: "hub71-events",
  name: "Hub71 Events",
  organization: "Hub71",
  url: "https://www.hub71.com/events",
  allowedHosts: ["hub71.com"],
  pathPattern: /^\/events\/[^/]+\/?$/i,
  maximumLinks: 12,
};
const now = new Date("2026-12-02T03:00:00Z");
const hours = 60 * 60 * 1_000;

test("a full calendar keeps leading links fresh and reaches every other allowed link within its fetch limit", () => {
  const urls = Array.from({ length: 29 }, (_, index) => `${calendar.url}/${index}`);
  const html = [...urls, urls[0], "https://another.example/events/foreign"]
    .map((url) => `<a href="${url}">View event</a>`).join("");
  const all = new Set<string>();
  for (let run = 0; run < 4; run++) {
    const slot = new Date(now.getTime() + run * 12 * hours);
    const links = directListingLinks(html, calendar, slot);
    assert.equal(links.length, 12);
    assert.equal(new Set(links).size, links.length);
    assert.deepEqual(links.slice(0, 6), urls.slice(0, 6));
    for (const link of links) all.add(link);
  }
  assert.deepEqual(all, new Set(urls));

  const scan = (iso: string) => directListingLinks(html, calendar, new Date(iso));
  assert.deepEqual(scan("2026-12-01T20:00:00Z"), scan("2026-12-02T07:59:59Z"));
  assert.notDeepEqual(scan("2026-12-02T07:59:59Z"), scan("2026-12-02T08:00:00Z"));
  assert.deepEqual(scan("2026-12-02T08:00:00Z"), scan("2026-12-02T19:59:59Z"));
});

const title = "Applied Robotics Workshop";
const registration = "Registration is open. Build robotics projects with engineering teams and mentors.";
const venue = (addressLocality: string, addressCountry?: string) => ({
  "@type": "Place", address: { "@type": "PostalAddress", addressLocality, addressCountry },
});
const event = (location: unknown, name = title) => ({
  "@type": "Event", name, location, startDate: "2026-12-16",
});

function readEvent(records: unknown[], description = registration) {
  const html = `<html><head><script type="application/ld+json">${JSON.stringify(records)}</script></head>
    <body><main><h1>${title}</h1><p>${description}</p></main></body></html>`;
  return candidateFromOfficialPageHtml(html, `${calendar.url}/applied-robotics`, calendar.key, calendar.name, calendar.organization, now);
}

test("a workshop with only a structured UAE venue can be delivered with that venue", () => {
  for (const location of [venue("Dubai"), venue("Masdar City", "AE"), "Sharjah, United Arab Emirates"]) {
    const candidate = readEvent([
      { ...event(venue("London", "GB"), "Another workshop"), url: `${calendar.url}/applied-robotics` },
      event(location),
    ]);
    assert.ok(candidate);
    assert.equal(candidate.name, title);
    assert.equal(candidate.decisionDetails.verification_method, "direct_page");
    assert.match(candidate.decisionDetails.location, /Dubai|Masdar City|Sharjah/);
    assert.equal(shouldNotifyDiscoveryCandidate(candidate, now), true);
  }
});

test("a foreign or unrelated venue cannot qualify a workshop and explicit access restrictions still apply", () => {
  assert.equal(readEvent([event(venue("Dubai", "AE"), "Related Dubai meetup")]), null);
  assert.equal(readEvent([{ ...event(venue("Dubai", "AE"), "Related Dubai meetup"), url: `${calendar.url}/applied-robotics#related` }]), null);
  assert.equal(readEvent([event(venue("Dubai", "AE"), "Dubai meetup"), event(venue("London", "GB"))]), null);
  assert.equal(readEvent([event(venue("Dubai", "US"))]), null);
  const invite = readEvent([event(venue("Dubai", "AE"))], registration + " This workshop is invite-only.");
  assert.ok(invite);
  assert.equal(shouldNotifyDiscoveryCandidate(invite, now), false);
});
