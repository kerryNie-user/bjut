import { X } from "lucide-react";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./dialog.css";

export function Dialog({
  title,
  close,
  children,
  wide = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useLayoutEffect(() => {
    const node = ref.current!;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    document.dispatchEvent(new Event("bjut:dialog-open"));
    node.querySelector<HTMLElement>(".sheet-title h3")?.focus({ preventScroll: true });
    return () => node.close?.();
  }, []);
  return createPortal(
    <dialog
      className={"sheet" + (wide ? " sheet-wide" : "")}
      aria-labelledby={label}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          close();
      }}
    >
      <div className="sheet-title">
        <h3 id={label} tabIndex={-1}>
          {title}
        </h3>
        <button type="button" aria-label="关闭" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div className="sheet-content">{children}</div>
    </dialog>,
    document.body,
  );
}
