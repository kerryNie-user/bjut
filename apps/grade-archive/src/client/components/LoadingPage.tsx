import { LoaderCircle } from "lucide-react";
import { usePageLoading } from "../hooks/usePageLoading";

export function LoadingPage() {
  usePageLoading(true);
  return <div className="view-loader" role="status" aria-label="正在打开">
    <LoaderCircle className="spin" size={22} aria-hidden="true" />
  </div>;
}
