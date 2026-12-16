import { CircleAlert, CircleCheck } from "lucide-react";
import { createPortal } from "react-dom";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import "../toast.css";

type ToastKind = "success" | "error";
type ToastAction = { label: string; href: string };
type ToastRequest = { kind: ToastKind; message: string; action?: ToastAction };
type ToastItem = ToastRequest & { id: number };

const ToastContext = createContext<{ notify: (toast: ToastRequest) => void } | null>(null);
const toastDurationMs = 4000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const remove = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.current.delete(id);
    }
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback((toast: ToastRequest) => {
    const id = nextId.current;
    nextId.current += 1;
    setToasts([{ ...toast, id }]);
    timers.current.set(id, setTimeout(() => remove(id), toastDurationMs));
  }, [remove]);

  useEffect(() => () => {
    for (const timer of timers.current.values()) clearTimeout(timer);
    timers.current.clear();
  }, []);

  const context = useMemo(() => ({ notify }), [notify]);

  return (
    <ToastContext.Provider value={context}>
      {children}
      {toasts.length > 0 && createPortal(<div className="toast-region" aria-label="操作反馈">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
            {toast.kind === "error" ? <CircleAlert size={16} aria-hidden="true" /> : <CircleCheck size={16} aria-hidden="true" />}
            <span className="toast-message">{toast.message}</span>
            {toast.action ? <a className="toast-action" href={toast.action.href}>{toast.action.label}</a> : null}
          </div>
        ))}
      </div>, document.getElementById("operation-status") ?? document.body)}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (context === null) throw new Error("useToast 必须在 ToastProvider 内使用");
  return context;
}
