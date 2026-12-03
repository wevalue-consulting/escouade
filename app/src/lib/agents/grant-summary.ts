import { plural, t } from "@/lib/i18n";
/**
 * How widely something is granted, in words rather than a fraction.
 *
 * "0/3" needs decoding and reads as a score. The two ends are the ones worth recognising without
 * reading (nothing holds it, or everything does), so they are named, and the middle is the only
 * case that gets a number.
 */
export function grantSummary(held: number, total: number): string {
  if (held === 0) return t("Aucun collègue IA", "No Bots");
  if (held === total)
    return total === 1
      ? t("1 collègue IA", "1 Bot")
      : t("Tous les collègues IA", "All Bots");
  return t(
    `${held} ${plural(held, "collègue IA", "collègues IA")} sur ${total}`,
    `${held} of ${total} Bots`,
  );
}
