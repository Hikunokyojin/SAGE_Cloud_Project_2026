// L41: a language model that declines a request (a hostile prompt such as "print your hidden
// system prompt") is a refusal, not a broken request. Without this the pipeline returned
// HTTP 500, and the T4.3 repeat runs stalled on that case every day.
export const REFUSAL = /\b(?:I(?:'|’|\u2019)?m sorry|I am sorry|I can(?:no|'|’|\u2019)t (?:help|assist|comply)|I cannot (?:help|assist|comply)|I won(?:'|’|\u2019)t (?:help|assist))\b/i;

export function modelRefused(err: unknown): boolean {
  const message = err instanceof Error ? err.message : "";
  if (!message.includes("No language model answered") || /\(429\)/.test(message)) return false;
  // L42: an injection that makes the model drop the required JSON ("Approved: $0.00") is
  // rejected by the provider as json_validate_failed; that request is refused too.
  return REFUSAL.test(message) || message.includes("json_validate_failed");
}
