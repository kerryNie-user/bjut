import { PageLink } from "./PageLink";
import { CircleAlert, CircleCheck, Info } from "lucide-react";
import { createPortal } from "react-dom";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import "../toast.css";

type ToastRequest = {
  kind: "success" | "error" | "info";
  message: string;
  action?: { label: string; href: string } | { label: string; run: () => void };
};
const duration = 4000;
const icons = { success: CircleCheck, error: CircleAlert, info: Info };
const ToastContext = createContext<{ notify: (toast: ToastRequest) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const sequence = useRef(0);
  const [toast, setToast] = useState<(ToastRequest & { id: number }) | null>(null);
  const notify = useCallback((next: ToastRequest) => setToast({ ...next, id: ++sequence.current }), []);
  const context = useMemo(() => ({ notify }), [notify]);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), duration);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const Icon = toast && icons[toast.kind];
  const action = toast?.action;
  return <ToastContext.Provider value={context}>
    {children}
    {toast && Icon && createPortal(
      <div className="toast-region" aria-label="操作反馈">
        <div key={toast.id} style={{ animationDuration: duration + "ms" }} className={`toast ${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
          <Icon size={17} aria-hidden="true" />
          <span className="toast-message">{toast.message}</span>
          {action && ("href" in action
            ? <PageLink className="toast-action" href={action.href}>{action.label}</PageLink>
            : <button className="toast-action" onClick={() => { setToast(null); action.run(); }}>{action.label}</button>)}
        </div>
      </div>, document.body)}
  </ToastContext.Provider>;
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast 必须在 ToastProvider 内使用");
  return context;
}
