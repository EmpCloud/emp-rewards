import { ArrowLeft } from "lucide-react";
import { tr } from "@/lib/i18n";

export function BackToDashboard() {
  const isSSO = localStorage.getItem("sso_source") === "empcloud";
  if (!isSSO) return null;

  return (
    <a
      href="https://app.empcloud.com/"
      className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-800 transition-colors"
    >
      <ArrowLeft className="h-4 w-4" />
      <span>{tr("EMP Cloud")}</span>
    </a>
  );
}
