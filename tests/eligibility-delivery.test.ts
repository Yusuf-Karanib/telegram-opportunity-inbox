import assert from "node:assert/strict";
import test from "node:test";
import {
  candidateFromOfficialPageHtml, gdgCandidateFromEventPage, shouldNotifyDiscoveryCandidate,
} from "../supabase/functions/_shared/discovery.ts";

const now = new Date("2026-12-02T03:00:00Z");

function gdg(description: string) {
  const eventData = {
    title: "GDG AI Workshop", chapter_title: "GDG Abu Dhabi",
    url: "https://gdg.community.dev/events/details/gdg-abu-dhabi-presents-ai-workshop/",
    start_date_iso: "2026-12-12T09:00:00+04:00", description,
    registration_required: true, allow_registration_as_a_guest: true,
  };
  const data = JSON.stringify({ props: { pageProps: { eventData } } });
  const html = '<script id="__NEXT_DATA__" type="application/json">' + data + "</script>";
  return gdgCandidateFromEventPage(html, "GDG Abu Dhabi", now);
}

function fellowship(eligibility: string) {
  const page = "<main><h1>Remote AI Research Fellowship</h1><p>Apply now for an online research cohort.</p><p>" +
    eligibility + "</p></main>";
  const candidate = candidateFromOfficialPageHtml(page, "https://www.hub71.com/program/remote-ai",
    "hub71", "Hub71", "Hub71", now);
  assert.ok(candidate);
  return candidate;
}

test("closed, full or waitlist-only GDG events are withheld even with guest registration enabled", () => {
  for (const status of ["Registration is closed", "Fully booked", "Tickets sold out", "Join the waitlist",
    "Waitlist only", "Invitation only", "RSVPs are closed", "Registration opens soon"]) {
    assert.equal(gdg(status), null, status);
  }
});

test("a GDG guest setting alone leaves registration unverified", () => {
  const unconfirmed = gdg("Meet the AI community in Abu Dhabi.");
  assert.ok(unconfirmed);
  assert.equal(unconfirmed.decisionDetails.listing_status, "unverified");
  assert.equal(shouldNotifyDiscoveryCandidate(unconfirmed, now), true);
  const open = gdg("Last year sold out. Early-bird tickets sold out. General registration is now open.");
  assert.ok(open);
  assert.equal(open.decisionDetails.listing_status, "open");
});

test("explicit foreign residence requirements survive extraction and prevent delivery", () => {
  for (const rule of ["Only residents of Canada are eligible.", "Applicants must live and work in Canada.",
    "Limited to residents of the United Kingdom.", "US residents only.", "Only Canadian residents may apply."]) {
    const candidate = fellowship(rule);
    assert.equal(candidate.decisionDetails.recommendation, "investigate", rule);
    assert.match(candidate.decisionDetails.restrictions, /Canada|Canadian|United Kingdom|US residents/);
    assert.equal(shouldNotifyDiscoveryCandidate(candidate, now), false, rule);
  }
});

test("UAE eligibility, nationality, preferences and multiple locations do not imply foreign-only residence", () => {
  for (const rule of ["Only residents of Canada or the UAE are eligible.", "Applicants must live in Abu Dhabi.",
    "Canadian citizens may apply from anywhere.", "Canadian residents preferred.", "Our mentors live in Canada.",
    "Open to residents of Canada. Other applicants are welcome too."]) {
    assert.equal(shouldNotifyDiscoveryCandidate(fellowship(rule), now), true, rule);
  }
  const ambiguous = fellowship("Applicants must live in a participating country.");
  assert.equal(ambiguous.decisionDetails.recommendation, "investigate");
  assert.match(ambiguous.decisionDetails.restrictions, /participating country/);
  assert.equal(shouldNotifyDiscoveryCandidate(ambiguous, now), true);
});
