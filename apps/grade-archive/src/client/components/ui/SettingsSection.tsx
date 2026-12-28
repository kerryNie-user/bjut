import { Panel } from "./Panel";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { IconTile } from "./IconTile";

type SectionProps = { id?: string; title: string; icon: LucideIcon; detail?: ReactNode; children: ReactNode };

export function SettingsSection({ id, title, icon: Icon, detail, children }: SectionProps) {
  return (
    <Panel id={id} className="settings-section" aria-label={title}>
      <div className="settings-heading">
        <IconTile icon={Icon} />
        <div>
          <h3>{title}</h3>
          {detail}
        </div>
      </div>
      <div className="settings-fields">{children}</div>
    </Panel>
  );
}
