/**
 * Works out which model class plays which part, so the app adapts to whatever
 * `labels.txt` the backend loaded instead of hard-coding two classes.
 *
 * A two-class model (thumbs up / sos) and a three-class one that adds a
 * background class both work, and so does any extra class beyond that: every
 * class that is neither the SOS nor the thumbs up counts as "no gesture", which
 * breaks a gesture streak rather than acting on it.
 */

export type ClassRole = "sos" | "clear" | "neutral";

export type ClassRoles = {
  /** The class that raises the alarm. */
  sos: string;
  /** The class that clears it. */
  thumb: string;
  /** A class meaning "nothing is happening", if the model has one. */
  neutral: string | null;
  /** Every class in display order, with the role the UI paints it as. */
  ordered: { label: string; role: ClassRole }[];
};

const SOS_HINTS = ["sos", "help", "distress", "emergency"];
const THUMB_HINTS = ["thumb", "ok", "safe"];
const NEUTRAL_HINTS = [
  "background",
  "nothing",
  "neutral",
  "none",
  "empty",
  "idle",
  "blank",
  "no gesture",
  "other",
  "unknown",
];

export function resolveClasses(labels: string[]): ClassRoles {
  const taken = new Set<string>();

  const byHint = (hints: string[]): string | null =>
    labels.find(
      (label) =>
        !taken.has(label) && hints.some((hint) => label.toLowerCase().includes(hint)),
    ) ?? null;

  /** Match on wording, and fall back to Teachable Machine's export order. */
  const take = (hints: string[], fallbackIndex: number): string => {
    const fallback = labels[fallbackIndex];
    const chosen =
      byHint(hints) ?? (fallback !== undefined && !taken.has(fallback) ? fallback : "");
    if (chosen) taken.add(chosen);
    return chosen;
  };

  const thumb = take(THUMB_HINTS, 0);
  const sos = take(SOS_HINTS, 1);

  // Anything left over means "no gesture"; prefer one that says so by name.
  const leftovers = labels.filter((label) => !taken.has(label));
  const neutral =
    leftovers.find((label) =>
      NEUTRAL_HINTS.some((hint) => label.toLowerCase().includes(hint)),
    ) ??
    leftovers[0] ??
    null;

  const ordered: ClassRoles["ordered"] = [];
  if (sos) ordered.push({ label: sos, role: "sos" });
  if (thumb) ordered.push({ label: thumb, role: "clear" });
  for (const label of leftovers) ordered.push({ label, role: "neutral" });

  return { sos, thumb, neutral, ordered };
}

/** True when the class is one the alarm rule acts on. */
export function isGesture(label: string, roles: ClassRoles): boolean {
  return label === roles.sos || label === roles.thumb;
}
