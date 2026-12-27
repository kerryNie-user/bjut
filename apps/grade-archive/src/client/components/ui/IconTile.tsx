import type { LucideIcon } from "lucide-react";

// Keep rounded backgrounds off the SVG so the icon's corners stay visible.
export function IconTile({ icon: Icon }: { icon: LucideIcon }) {
  return <span className="icon-tile" aria-hidden="true"><Icon /></span>;
}
