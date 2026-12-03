import assert from "node:assert/strict";
import test from "node:test";
import {
  candidateFromBraveResult,
  candidateFromOfficialPageHtml,
  directListingLinks,
  ELEVENLABS_PLACEMENTS,
  isOfficialOpportunityUrl,
  opportunitySearchQueries,
  shouldNotifyDiscoveryCandidate,
} from "../supabase/functions/_shared/discovery.ts";

const now = new Date("2026-12-02T03:00:00Z");

test("three UAE evenings add nine focused searches within the existing 15 requests per run", () => {
  const morning = opportunitySearchQueries(now);
  const broadKeys = new Set(morning.map((search) => search.key));
  const extraKeys = new Set<string>();
  for (const day of ["02", "03", "04"]) {
    const searches = opportunitySearchQueries(new Date(`2026-12-${day}T15:00:00Z`));
    assert.equal(searches.length, 15);
    assert.equal(new Set(searches.map((s) => s.key)).size, 15);
    const focused = searches.filter((s) => !broadKeys.has(s.key));
    assert.equal(focused.length, 3);
    for (const search of focused) {
      extraKeys.add(search.key);
      assert.equal(search.freshness, "pm");
    }
    for (const search of searches) {
      assert.ok(search.query.length <= 600 && search.query.trim().split(/\s+/).length <= 75);
    }
    for (const key of ["uae-events", "uae-arabic-opportunities", "linkedin-public-posts", "x-public-posts", "instagram-public-posts"]) {
      assert.ok(searches.some((search) => search.key === key));
    }
  }
  assert.equal(extraKeys.size, 9);
  assert.ok(extraKeys.has("builder-meetups") && extraKeys.has("university-labs") && extraKeys.has("employer-placements"));
  const newYear = opportunitySearchQueries(new Date("2026-12-31T20:01:00Z"));
  assert.match(newYear[0].query, /2027 OR 2028/);
});

test("the ElevenLabs careers directory yields placements, and the detail page still decides availability", () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const base = `https://elevenlabs.io/careers/${id}`;
  const url = `${base}/software-intern`;
  const html = `<a href="${url}">Software Intern</a><a href="${base}/lead">Software lead</a>
    <a href="/careers/positions">View internships</a><a href="https://example.com/careers/${id}/intern">Intern</a>`;
  assert.deepEqual(directListingLinks(html, ELEVENLABS_PLACEMENTS, now), [url]);
  const read = (title: string, status: string) => candidateFromOfficialPageHtml(
    `<main><h1>${title}</h1><p>A remote AI research team in Dubai offers software mentorship.</p><p>${status}</p></main>`,
    url, ELEVENLABS_PLACEMENTS.key, ELEVENLABS_PLACEMENTS.name, "ElevenLabs", now,
  );
  const open = read("Software Intern", "Applications are open.");
  assert.ok(open);
  assert.equal(open.category, "internship");
  assert.equal(open.decisionDetails.verification_method, "direct_page");
  assert.ok(shouldNotifyDiscoveryCandidate(open, now));
  assert.equal(read("Software Intern", "Applications are closed."), null);
  assert.equal(read("Senior Software Engineer", "Applications are open."), null);
  assert.equal(isOfficialOpportunityUrl(ELEVENLABS_PLACEMENTS.url), false);
  assert.equal(isOfficialOpportunityUrl(url), true);
  const snippet = candidateFromBraveResult({
    title: "Software Intern", url, description: "Applications open for a remote AI internship in Dubai with software mentors.",
  }, now);
  assert.ok(snippet);
  assert.equal(shouldNotifyDiscoveryCandidate(snippet, now), false);
});

test("current Luma links keep the same evidence requirements as older lu.ma links", () => {
  for (const host of ["lu.ma", "luma.com"]) {
    const candidate = candidateFromBraveResult({
      title: "AI builders meetup in Dubai",
      url: `https://${host}/ai-builders`,
      description: "Registration is open for a software workshop with mentors in Dubai. Event date: 12 December 2026.",
    }, now);
    assert.ok(candidate);
    assert.equal(candidate.decisionDetails.evidence_level, "aggregator");
    assert.equal(candidate.decisionDetails.source_platform, "Luma");
    assert.equal(shouldNotifyDiscoveryCandidate(candidate, now), true);
  }
});
