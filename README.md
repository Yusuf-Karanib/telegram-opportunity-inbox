# Yusuf's Telegram Opportunity Inbox

A private Telegram bot for meaningful UAE-accessible jobs, internships, programs, competitions, hackathons, and events.

Paste or forward opportunity text. The bot creates a review draft, extracts only supported details, warns about likely duplicates, and waits for confirmation before saving. Unknown values stay empty.

The scout runs at **7:00 AM and 7:00 PM UAE time**. Every run checks direct official pages for GDG UAE chapters, Dubai Future Foundation, Hub71, startAD, MBZUAI AI Nexus, ChallengeON, 42 Abu Dhabi, NASA Space Apps UAE, AI for Good, Dubai Future Forum, Dubai AI Campus, Dubai AI Festival, Dubai Chambers, and ADNEC. It also runs fifteen English and Arabic public web searches across UAE organizations, universities, communities, event calendars, platforms, and indexed social posts. Use `/discover` to run the same check immediately.

The evening run rotates three of its fifteen searches across employers, research labs, builder meetups and startup cohorts. Over three evenings it uses nine focused queries. Longer organizer calendars keep their leading links in every scan and rotate the remaining links. The scout also reads the ElevenLabs careers directory for internships, apprenticeships and fellowships. A role must pass the usual date, access and relevance checks.

When a scheduled search finds nothing new, the bot sends a short confirmation. Delivery problems appear in the search result and in `/health`.

Public social posts are discovery leads, not proof. They are sent only when they clearly say applications or registration are open and include a future date. The bot checks recent social results each run, but it does not log into social accounts or read private or unindexed posts.

The bot classifies every message first. Technical news, security alerts, completion posts, and unclear items cannot be saved as opportunities unless Yusuf manually changes them to a real opportunity category.

## What it tracks

- Opportunity name and organization
- Category and source link
- Date discovered
- Application or registration status
- Deadline and event date
- Next action and reminder date
- Notes and outcome
- Course activity

Discovery cards are intentionally short: title, organization/category, a brief description, and only useful known facts such as date, location, cost, eligibility, restrictions, and commitment. Unknown fields, scores, repeated warnings, and source-analysis text are hidden.

The human-readable retained list is [OPPORTUNITY_TRACKER.md](OPPORTUNITY_TRACKER.md). Its items are also seeded into the private Telegram inbox as `Saved`, never as applied or registered.

## Views

Use `/inbox` for Saved/Planning, Upcoming, Overdue, Waiting, Registered, Accepted, Rejected, Completed, and Archived views.

Event and application alerts arrive before the relevant date. A date-only event gets a reminder the previous morning at 9 AM UAE time. Passed deadlines remain visible in Overdue. A finished event stays in your saved history until you change its status. You can still set a follow-up for after it ends.

Use `/health` to see the last search result, source failures, and cards waiting to send. `/discover` starts a manual search; repeated requests within ten minutes are skipped. The database prevents overlapping searches and records interrupted runs.

## Important safety rule

Pasted text never changes an item's status to applied, registered, accepted, or completed. Yusuf must confirm status with a button or `/status` command.

Dates are filled only when a clear label is present, such as `Deadline:` or `Event:`. Unlabelled dates are shown as possible dates but are not assigned.

The scout filters out expired or closed listings, articles, guides, technical news, security alerts, completion posts, invite-only items, and likely duplicates. Ordinary third-party articles are not delivered. Public social and opportunity-platform listings require an explicit open status and a future date.

Official URLs are checked again when an event is rescheduled, reopened, or reused for a new future edition. An old date no longer blocks the corrected opportunity forever.

Search snippets are leads. An official-domain result must be opened and its current page read before it can be delivered as an official opportunity. News stories, About pages, agendas, sponsorship sales, and exhibition-package sales are excluded. Social and platform leads need an explicit open-registration statement and a future date.

The scout sends at most five cards per run and stores up to fifty new suitable matches in a private queue. Remaining cards are checked again before later delivery. Nearby deadlines receive higher priority. A dismissed suggestion stays dismissed.

The lightweight page reader ignores menus, hidden dialogs, unrelated programme cards, speaker biographies, and website chatbots. Cards retain known ticket tiers, membership fees, VAT wording, and multi-day event dates. Conflicting organizer dates are flagged and left unassigned.

## Cost and stack

- Telegram bot
- Supabase Free database, Edge Functions, and schedule
- Brave Search API for broad public web and social-page discovery
- Direct checks of selected official pages and the official ChallengeON feed
- Rule-based verification and extraction; no LLM API required

The fifteen searches run twice daily, or about 900 searches in a 30-day month and 930 in a 31-day month. This stays within the current 1,000-request monthly credit, but leaves room for only a few manual `/discover` runs. Check Brave's current plan and credit requirements before enabling it. Search results are provided by [Brave Search API](https://brave.com/search/api/).

The package reuses the safe deployment pattern from the AI News Inbox but is a separate bot. Telegram allows only one webhook per bot token, so do not reuse the AI News bot token unless both products are deliberately merged later.

Start with [SETUP.md](SETUP.md).
