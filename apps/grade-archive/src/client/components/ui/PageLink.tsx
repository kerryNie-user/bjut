import type { AnchorHTMLAttributes } from "react";
import { Link, useInRouterContext } from "react-router-dom";

// Keep the same navigation path for sidebar links, in-page shortcuts and toasts.
export function PageLink({ href, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const inRouter = useInRouterContext();
  return inRouter && href.startsWith("/") && !href.startsWith("//") ? (
    <Link to={href} {...props} />
  ) : (
    <a href={href} {...props} />
  );
}
