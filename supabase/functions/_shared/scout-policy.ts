import type { OpportunityDiscoveryCandidateRow } from "./types.ts";
import { dubaiDateString, formatDubaiMoment } from "./utils.ts";

export interface DiscoveryRunRow {
  id: string;
  status: "running" | "completed" | "partial" | "failed";
  scheduled: boolean;
  started_at: string;
  finished_at: string | null;
  metrics: Record<string, unknown>;
  error_message: string | null;
}

export function discoveryRunKey(
  scheduled: boolean,
  now: Date,
  purpose: "search" | "preview" | "maintenance" = "search",
): string {
  if (purpose !== "search") return `${purpose}:${crypto.randomUUID()}`;
  if (!scheduled) return `manual:${crypto.randomUUID()}`;
  const hour = Number(new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Dubai",
    hour: "numeric",
    hourCycle: "h23",
  }).format(now));
  return `scheduled:${dubaiDateString(now)}:${hour < 12 ? "morning" : "evening"}`;
}

export function discoveryCandidateExpired(
  row: Pick<OpportunityDiscoveryCandidateRow, "event_at" | "deadline_at" | "decision_details">,
  now = new Date(),
): boolean {
  const end = row.decision_details?.event_end_at ?? row.event_at;
  return Boolean(
    (row.deadline_at && new Date(row.deadline_at) < now) ||
      (end && new Date(end) < now),
  );
}

export function deliveryProblemText(metrics: Record<string, unknown>): string {
  const failed = Number(metrics.deliveryFailed ?? 0);
  const unknown = Number(metrics.deliveryUnknown ?? 0);
  const recordingErrors = Number(metrics.deliveryRecordErrors ?? 0);
  return [
    failed > 0 ? `Telegram could not send ${failed} card${failed === 1 ? "" : "s"}.` : "",
    unknown > 0 ? `Delivery unconfirmed for ${unknown} card${unknown === 1 ? "" : "s"}. Automatic retry is off for those cards.` : "",
    recordingErrors > 0 ? `Could not record ${recordingErrors} delivery result${recordingErrors === 1 ? "" : "s"}.` : "",
  ].filter(Boolean).join(" ");
}

export function emptyDiscoveryOutcome(metrics: Record<string, unknown>, queued: number, duplicates: number): string {
  const problem = deliveryProblemText(metrics);
  if (problem || queued > 0) return [problem, `Waiting to send: ${queued}.`].filter(Boolean).join(" ");
  if (duplicates > 0) return `No new cards. ${duplicates} matches were already seen.`;
  return "No new suitable opportunities passed verification.";
}

export function discoveryHealthText(run: DiscoveryRunRow | null, now = new Date()): string {
  if (!run) return "No search has been recorded yet. Send /discover to run one.\nScheduled: 7 AM and 7 PM UAE time.";
  const age = now.getTime() - new Date(run.started_at).getTime();
  const state = run.status === "running"
    ? age > 6 * 60_000 ? "Stopped before finishing" : "Still searching"
    : run.status === "failed"
    ? "Failed"
    : run.status === "partial"
    ? "Finished with problems"
    : "Finished";
  const metrics = run.metrics ?? {};
  const lines = [
    `Last search: ${formatDubaiMoment(run.started_at, "datetime")} — ${state}`,
    `Cards sent: ${Number(metrics.sent ?? 0)}. Waiting to send: ${Number(metrics.queued ?? 0)}.`,
    deliveryProblemText(metrics),
    `Official sources: ${Number(metrics.officialSourcesChecked ?? 0)}. Web searches: ${
      Number(metrics.queriesRun ?? 0)
    }.`,
    "Scheduled: 7 AM and 7 PM UAE time.",
  ];
  if (age > 16 * 60 * 60_000) lines.push("The latest scheduled search may have been missed. Send /discover.");
  if (run.status === "failed" && run.error_message) lines.push(`Problem: ${run.error_message.slice(0, 200)}`);
  return lines.filter(Boolean).join("\n");
}
