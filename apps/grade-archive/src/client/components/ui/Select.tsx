import { popupRoot, useAnchoredPopup } from "./AnchoredPopup";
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

  useAnchoredPopup(trigger, popup, open, () => setCursor(null), count);

  // 鼠标按下时保留焦点，避免 Safari 在第二次点击前先触发失焦关闭。
  function toggle() {
    trigger.current?.focus({ preventScroll: true });
    setCursor((current) => (current === null ? initial : null));
  }

  return { trigger, popup, id, open, cursor, setCursor, unavailable, toggle };
}

export function Select({ "aria-label": label, className, options, value, disabled, onChange }: SelectProps) {
  const selected = options.findIndex((option) => option.value === value);
  const { trigger, popup, id, open, cursor, setCursor, unavailable, toggle } = useChoicePopup(
    options.length,
    disabled,
    Math.max(0, selected),
  );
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
      case "Home":
        setCursor(0);
        break;
      case "End":
        setCursor(options.length - 1);
        break;
      default:
        return;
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
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
      >
        <span>{options[selected]?.label ?? options[0]?.label ?? "—"}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            className="choice-list"
            role="listbox"
            aria-label={label}
            id={id}
            ref={popup}
            onMouseDown={(event) => event.preventDefault()}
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
          popupRoot(trigger),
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

export function CheckList<T extends string>({
  "aria-label": label,
  summary,
  options,
  selected,
  onToggle,
  disabled,
}: CheckListProps<T>) {
  const { trigger, popup, id, open, cursor, setCursor, unavailable, toggle } = useChoicePopup(
    options.length,
    disabled,
    -1,
  );

  function keyDown(event: KeyboardEvent) {
    const controls = popup.current?.querySelectorAll("input");
    const index = controls ? Array.from(controls).indexOf(event.target as HTMLInputElement) : -1;
    const last = options.length - 1;
    if (
      open &&
      (event.key === "Escape" || (event.key === "Tab" && (event.shiftKey ? index <= 0 : index === last)))
    ) {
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

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="choice-select"
        disabled={unavailable}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
        onKeyDown={keyDown}
      >
        <span>{summary}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={popup}
            id={id}
            role="group"
            aria-label={label}
            className="choice-list choice-checks"
            onKeyDown={keyDown}
          >
            {options.map((option) => (
              <label key={option.value} className="choice-option">
                <input
                  type="checkbox"
                  checked={selected.includes(option.value)}
                  onChange={() => onToggle(option.value)}
                />
                {option.label}
              </label>
            ))}
          </div>,
          popupRoot(trigger),
        )}
    </>
  );
}

export function SearchSelect({ "aria-label": label, value, options, disabled, onChange, placeholder }:
  SelectProps & { placeholder: string }) {
  const id = useId();
  const trigger = useRef<HTMLInputElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [term, setTerm] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const selected = options.find(o => o.value === value);
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const keyword = normalize(term ?? "");
  const choices = keyword ? options.filter(o => normalize(o.label).includes(keyword)) : options;
  const open = term !== null && !disabled;
  const active = Math.min(index, choices.length - 1);
  const close = () => setTerm(null);
  const start = () => {
    if (open) return;
    setIndex(Math.max(0, options.findIndex(o => o.value === value)));
    setTerm("");
  };
  const choose = (i: number) => {
    const option = choices[i];
    if (!option) return;
    close();
    onChange(option.value);
  };
  useAnchoredPopup(trigger, popup, open, close, choices.length);
  useLayoutEffect(() => {
    if (!open) return;
    const list = popup.current;
    const el = list?.children[active] as HTMLElement | undefined;
    if (!list || !el) return;
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop;
    else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight;
  }, [open, active, keyword]);
  return <>
    <input type="search" ref={trigger} role="combobox" aria-label={label} autoComplete="off"
      placeholder={selected?.label || placeholder} disabled={disabled} aria-autocomplete="list"
      aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open && active >= 0 ? id + "-" + active : undefined}
      value={term ?? selected?.label ?? ""} onFocus={start} onClick={start} onBlur={close}
      onChange={event => { setTerm(event.target.value); setIndex(0); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && open) close();
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          if (!open) start();
          else setIndex(Math.max(0, Math.min(choices.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))));
        } else if (event.key === "Enter" && open) choose(active);
        else return;
        event.preventDefault();
      }} />
    {open && createPortal(
      <div className="choice-list" role="listbox" aria-label={label} id={id} ref={popup}
        onMouseDown={event => event.preventDefault()}>
        {choices.map((o, i) =>
          <div className="choice-option" key={o.value} role="option" id={id + "-" + i}
            aria-selected={o.value === value} data-active={i === active} onClick={() => choose(i)}>
            <span>{o.label}</span>
            {o.value === value && <Check size={15} aria-hidden="true" />}
          </div>)}
        {!choices.length && <div className="choice-option" role="option" aria-disabled="true">没有匹配项</div>}
      </div>, popupRoot(trigger))}
  </>;
}
