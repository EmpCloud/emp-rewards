import { tr } from "@/lib/i18n";

export function PointDebtNotice({ balance }: { balance: number }) {
  if (balance >= 0) return null;
  return (
    <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:text-amber-200">
      {tr("Your account has a negative point balance. This can happen when awarded credits are reversed after being spent. New points reduce this debt. Contact your administrator if you need a balance review.")}
    </p>
  );
}
