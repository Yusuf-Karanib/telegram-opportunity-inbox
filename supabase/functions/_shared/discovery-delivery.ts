import { AmbiguousTelegramError } from "./telegram.ts";
import { safeError } from "./utils.ts";

type DeliveryState = "sent" | "failed" | "unknown";

export interface DeliveryResult {
  status: DeliveryState;
  recorded: boolean;
}

export function remainingCardAttempts(
  limit: number,
  sent: number,
  delivery: { deliveryFailed: number; deliveryUnknown: number },
): number {
  return Math.max(0, limit - sent - delivery.deliveryFailed - delivery.deliveryUnknown);
}

/** Call only after the database claim. A recording failure must never repeat the send. */
export async function deliverClaimedCard(
  send: () => Promise<number>,
  record: (status: DeliveryState, messageId: number | null, error: string | null) => Promise<void>,
): Promise<DeliveryResult> {
  let status: DeliveryState = "sent";
  let messageId: number | null = null;
  let errorMessage: string | null = null;
  try {
    messageId = await send();
  } catch (error) {
    status = error instanceof AmbiguousTelegramError ? "unknown" : "failed";
    errorMessage = safeError(error);
  }
  try {
    await record(status, messageId, errorMessage);
    return { status, recorded: true };
  } catch (error) {
    // The claim stays in 'sending' until stale-claim cleanup marks it unknown.
    console.error(`Could not record Telegram delivery status: ${safeError(error)}`);
    return { status, recorded: false };
  }
}
