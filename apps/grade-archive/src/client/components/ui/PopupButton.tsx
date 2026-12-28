import {
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useAnchoredPopup } from "./AnchoredPopup";
import { Action } from "./Button";

type Props = Pick<
  ComponentPropsWithoutRef<"button">,
  "children" | "className" | "style" | "title" | "aria-label"
> & {
  panel: ReactNode;
  panelLabel: string;
  panelClass: string;
  maxHeight?: number;
  layoutKey?: string;
  onOpenChange?: (open: boolean) => void;
};

// Keep nested panels in the DOM under their parent for outside-click handling.
// The browser top layer lets details extend outside a narrow or scrolling list.
export function PopupButton({
  panel,
  panelLabel,
  panelClass,
  maxHeight,
  layoutKey = "",
  onOpenChange,
  ...props
}: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open) return;
    content.current?.showPopover?.();
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);
  useAnchoredPopup(trigger, content, open, () => setOpen(false), layoutKey, maxHeight);
  const escape = (event: KeyboardEvent) => {
    if (!open || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <Action
        {...props}
        ref={trigger}
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        onKeyDown={escape}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setOpen(!open);
        }}
      />
      {open && (
        <div
          ref={content}
          id={id}
          className={panelClass}
          role="region"
          aria-label={panelLabel}
          popover={typeof HTMLElement.prototype.showPopover === "function" ? "manual" : undefined}
          onKeyDown={escape}
        >
          {panel}
        </div>
      )}
    </>
  );
}
