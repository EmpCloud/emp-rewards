import { tr } from "@/lib/i18n";

export function ErrorNotice({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
      <span>{message}</span>
      <button type="button" onClick={onRetry} className="rounded border border-current px-3 py-1 font-medium">
        {tr("Retry")}
      </button>
    </div>
  );
}
