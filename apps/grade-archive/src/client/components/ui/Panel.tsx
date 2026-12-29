import { ChevronDown } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { Action } from "./Button";

type Props = HTMLAttributes<HTMLElement>;

export function Panel({ as: Element = "section", className = "", ...props }: Props & { as?: "section" | "div" }) {
  return <Element className={`panel ${className}`.trim()} {...props} />;
}
export function PanelHeading({
  as: Element = "header",
  className = "",
  ...props
}: Props & { as?: "header" | "div" }) {
  return <Element className={`panel-heading ${className}`.trim()} {...props} />;
}

type DisclosureBarProps = {
  label: string;
  count?: number;
  expanded: boolean;
  controls: string;
  disabled?: boolean;
  onToggle: () => void;
  children: ReactNode;
};

export function DisclosureBar({ label, count, expanded, controls, disabled, onToggle, children }: DisclosureBarProps) {
  return <PanelHeading className="disclosure-bar">
    <h3>
      <Action className="disclosure-toggle" aria-label={(expanded ? "收起" : "展开") + label}
        aria-expanded={expanded} aria-controls={expanded ? controls : undefined} disabled={disabled} onClick={onToggle}>
        <ChevronDown size={16} aria-hidden="true" />{label}{count != null && <span>{count}</span>}
      </Action>
    </h3>
    <div className="disclosure-actions">{children}</div>
  </PanelHeading>;
}

export function ErrorState({ className = "", ...props }: Props) {
  return <div className={`error-state ${className}`.trim()} role="alert" {...props} />;
}
export function TableFrame({ className = "", ...props }: Props) {
  return <div className={`table-wrap ${className}`.trim()} {...props} />;
}
