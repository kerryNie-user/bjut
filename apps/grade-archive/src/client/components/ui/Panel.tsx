import type { HTMLAttributes } from "react";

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
export function ErrorState({ className = "", ...props }: Props) {
  return <div className={`error-state ${className}`.trim()} role="alert" {...props} />;
}
export function TableFrame({ className = "", ...props }: Props) {
  return <div className={`table-wrap ${className}`.trim()} {...props} />;
}
