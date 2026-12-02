/** What the person last chose for the dock; null until they toggle it. */
export type DockChoice = "open" | "closed" | null;

const IN_FLIGHT = new Set(["running", "rendering", "queued", "preparing"]);
const EXPORT_CANCELED = "export_canceled";

/**
 * Whether the exports dock shows its rows. It sits over the timeline, so
 * it opens while something renders or waits and rests on its header once
 * everything has finished. A failure keeps it open until it is dismissed:
 * resting on the header would hide why the export never came. A toggle wins
 * until the next export starts.
 */
export function exportsDockOpen(statuses: readonly string[], choice: DockChoice): boolean {
  if (choice !== null) {
    return choice === "open";
  }
  return inFlightCount(statuses) > 0 || statuses.includes("error");
}

/** A row's status as the dock reads it. A cancel settles the row as an error,
 * but the person stopped it, so the dock files it apart from failures. */
export function dockStatus(row: { status: string; errorCode?: string }): string {
  if (row.status === "error" && row.errorCode === EXPORT_CANCELED) {
    return "canceled";
  }
  return row.status;
}

/** How many exports are rendering or waiting their turn. */
export function inFlightCount(statuses: readonly string[]): number {
  return statuses.filter((s) => IN_FLIGHT.has(s)).length;
}
