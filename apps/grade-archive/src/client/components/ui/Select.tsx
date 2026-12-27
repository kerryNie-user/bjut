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

function useChoicePopup(count: number, disabled?: boolean, initial = 0) {
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const unavailable = !!disabled || !count;
  const open = !unavailable && cursor !== null;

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
  }, [open, count]);

  // 鼠标按下时保留焦点，避免 Safari 在第二次点击前先触发失焦关闭。
  function toggle() {
    trigger.current?.focus({ preventScroll: true });
    setCursor(current => current === null ? initial : null);
  }

  return { trigger, popup, id, open, cursor, setCursor, unavailable, toggle };
}

export function Select({ "aria-label": label, className, options, value, disabled, onChange }: SelectProps) {
  const selected = options.findIndex(option => option.value === value);
  const { trigger, popup, id, open, cursor, setCursor, unavailable, toggle } = useChoicePopup(options.length, disabled, Math.max(0, selected));
  const active = Math.min(cursor ?? Math.max(0, selected), options.length - 1);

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
        onMouseDown={event => event.preventDefault()}
        onClick={toggle}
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

interface CheckListProps<T extends string> {
  "aria-label": string;
  summary: string;
  options: readonly { value: T; label: string }[];
  selected: readonly T[];
  onToggle: (value: T) => void;
  disabled?: boolean;
}

export function CheckList<T extends string>({ "aria-label": label, summary, options, selected, onToggle, disabled }: CheckListProps<T>) {
  const { trigger, popup, id, open, cursor, setCursor, unavailable, toggle } = useChoicePopup(options.length, disabled, -1);

  function keyDown(event: KeyboardEvent) {
    const controls = popup.current?.querySelectorAll("input");
    const index = controls ? Array.from(controls).indexOf(event.target as HTMLInputElement) : -1;
    const last = options.length - 1;
    if (open && (event.key === "Escape" || (event.key === "Tab" && (event.shiftKey ? index <= 0 : index === last)))) {
      setCursor(null);
      trigger.current?.focus({ preventScroll: true });
      if (event.key === "Escape") event.preventDefault();
      return;
    }
    if (!open && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      setCursor(0);
      return;
    }
    if (event.key === "Enter" && index >= 0) {
      event.preventDefault();
      controls?.[index]?.click();
      return;
    }
    let next: number;
    if (event.key === "ArrowDown" || event.key === "Home" || (open && event.key === "Tab" && index < 0)) {
      next = event.key === "Home" ? 0 : Math.min(index + 1, last);
    } else if (event.key === "ArrowUp" || event.key === "End") {
      next = index < 0 || event.key === "End" ? last : Math.max(index - 1, 0);
    } else return;
    event.preventDefault();
    if (controls) controls[next]?.focus();
    else setCursor(next);
  }

  useLayoutEffect(() => {
    if (open && cursor !== null && cursor >= 0) {
      popup.current?.querySelectorAll("input")[cursor]?.focus();
    }
  }, [open, cursor, popup]);

  return <>
    <button type="button" ref={trigger} className="choice-select choice-checklist" disabled={unavailable}
      aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}
      onMouseDown={event => event.preventDefault()} onClick={toggle} onKeyDown={keyDown}>
      <span>{summary}</span><ChevronDown size={15} aria-hidden="true" />
    </button>
    {open && createPortal(
      <div ref={popup} id={id} role="group" aria-label={label} className="choice-list choice-checks" onKeyDown={keyDown}>
        {options.map(option => <label key={option.value} className="choice-option">
          <input type="checkbox" checked={selected.includes(option.value)} onChange={() => onToggle(option.value)} />
          {option.label}
        </label>)}
      </div>, document.body,
    )}
  </>;
}
