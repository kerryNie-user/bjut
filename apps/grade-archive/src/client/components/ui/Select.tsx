import { Check, ChevronDown } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import "./select.css";

interface SelectProps {
  "aria-label": string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
}

const margin = 12;
const gap = 8;

export function Select({ "aria-label": label, className, options, value, disabled, onChange }: SelectProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const selected = options.findIndex(option => option.value === value);
  const unavailable = disabled || !options.length;
  const open = !unavailable && cursor !== null;
  const active = Math.min(cursor ?? Math.max(0, selected), options.length - 1);

  useLayoutEffect(() => {
    if (unavailable) setCursor(null);
  }, [unavailable]);

  // A table or a horizontally scrolling toolbar must not clip its list.
  useLayoutEffect(() => {
    const button = trigger.current;
    const list = popup.current;
    if (!open || !button || !list) return;
    const place = () => {
      const box = button.getBoundingClientRect();
      const { innerWidth, innerHeight } = window;
      if (box.bottom < 0 || box.top > innerHeight || box.right < 0 || box.left > innerWidth) {
        setCursor(null);
        return;
      }
      const width = Math.max(0, innerWidth - 2 * margin);
      list.style.minWidth = Math.min(width, box.width) + "px";
      list.style.maxWidth = width + "px";
      const above = box.top - gap - margin;
      const below = innerHeight - box.bottom - gap - margin;
      const up = below < Math.min(list.scrollHeight, 288) && above > below;
      list.style.maxHeight = Math.min(288, Math.max(0, up ? above : below)) + "px";
      list.style.top = (up ? box.top - gap - list.offsetHeight : box.bottom + gap) + "px";
      list.style.left = Math.max(margin, Math.min(box.left, innerWidth - list.offsetWidth - margin)) + "px";
    };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !button.contains(event.target) && !list.contains(event.target)) setCursor(null);
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    document.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("pointerdown", outside);
    };
  }, [open, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    const list = popup.current;
    const item = list?.children[active] as HTMLElement | undefined;
    if (!item || !list) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [active, open]);

  function choose(index: number) {
    const option = options[index];
    setCursor(null);
    trigger.current?.focus({ preventScroll: true });
    if (option && option.value !== value) onChange(option.value);
  }

  function keyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "Tab") {
      setCursor(null);
      return;
    }
    switch (event.key) {
      case "Escape":
        if (!open) return;
        setCursor(null);
        break;
      case " ":
      case "Enter":
        if (open) choose(active);
        else setCursor(active);
        break;
      case "ArrowDown":
        setCursor(open ? Math.min(active + 1, options.length - 1) : active);
        break;
      case "ArrowUp":
        setCursor(open ? Math.max(active - 1, 0) : active);
        break;
      case "Home": setCursor(0); break;
      case "End": setCursor(options.length - 1); break;
      default: return;
    }
    event.preventDefault();
  }

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className={`choice-select ${className ?? ""}`}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-activedescendant={open ? `${id}-${active}` : undefined}
        aria-haspopup="listbox"
        disabled={unavailable}
        onKeyDown={keyDown}
        onBlur={() => setCursor(null)}
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setCursor(open ? null : active);
        }}
      >
        <span>{options[selected]?.label ?? options[0]?.label ?? "—"}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open && createPortal(
        <div
          className="choice-list"
          role="listbox"
          aria-label={label}
          id={id}
          ref={popup}
          onMouseDown={event => event.preventDefault()}
        >
          {options.map((option, index) => (
            <div
              key={option.value}
              id={`${id}-${index}`}
              className="choice-option"
              role="option"
              aria-selected={index === selected}
              data-active={index === active}
              onClick={() => choose(index)}
            >
              <span>{option.label}</span>
              {selected === index && <Check size={15} aria-hidden="true" />}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
