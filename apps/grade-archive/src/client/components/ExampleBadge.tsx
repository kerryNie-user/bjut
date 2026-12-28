import { Anchor, useToast } from "./ui";
import { useEffect } from "react";

export function ExampleBadge() {
  const { notify } = useToast();
  useEffect(() => {
    function guard(event: MouseEvent) {
      const el = event.target instanceof Element ? event.target.closest("a") : null;
      if (!el) return;
      const target = new URL(el.href, location.href);
      if (target.origin === location.origin && !target.pathname.startsWith("/api/")) return;
      event.preventDefault();
      notify({ kind: "info", message: "示例中不打开真实校园服务" });
    }
    document.addEventListener("click", guard, true);
    document.addEventListener("auxclick", guard, true);
    return () => {
      document.removeEventListener("click", guard, true);
      document.removeEventListener("auxclick", guard, true);
    };
  }, [notify]);
  return (
    <div className="example-badge">
      <strong>示例数据</strong>
      <Anchor href="/">退出示例</Anchor>
    </div>
  );
}
