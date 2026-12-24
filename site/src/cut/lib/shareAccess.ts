// Who may open a share, decided once for projects and library folders alike.
import { failureCode, UserError } from "./userError";

/** The refusal an account with an unproven address reads, by its code in the
 * `errors` catalog. The share pages offer the way to prove it. */
export const SHARE_EMAIL_UNVERIFIED = "share_email_unverified";
export const shareEmailUnverified = () =>
  new UserError(SHARE_EMAIL_UNVERIFIED, "Confirm your email address to open this share.");

/** What the assistant is told when a share refuses an unproven address, or
 * null when the reply is some other refusal. */
export async function unverifiedShareError(reply: Response): Promise<Error | null> {
  const refusal = failureCode(await reply.clone().json().catch(() => null));
  if (refusal?.code !== SHARE_EMAIL_UNVERIFIED) {
    return null;
  }
  return new Error("This account's email address is not confirmed, so invites to it do not count yet. Open the share link in a browser and connect Google there, then try again.");
}

export type ShareViewer = { id: string; email: string; emailVerified: boolean };
export type ShareDecision = "allowed" | "signed-out" | "unverified" | "not-invited";

/** Decide whether this viewer may open the share. Anyone can sign up with a
 * password under an address they do not hold, so an invite counts only once
 * the address is proven. An unproven account hears "unverified" whether or not
 * it is on the list, so the answer never says who was invited. */
export function shareAccess(
  share: { access: string; emails: string[]; userId: string },
  viewer: ShareViewer | null,
): ShareDecision {
  if (share.access === "public") {
    return "allowed";
  }
  if (!viewer) {
    return "signed-out";
  }
  if (viewer.id === share.userId) {
    return "allowed";
  }
  if (!viewer.emailVerified) {
    return "unverified";
  }
  return share.emails.includes(viewer.email.trim().toLowerCase()) ? "allowed" : "not-invited";
}
