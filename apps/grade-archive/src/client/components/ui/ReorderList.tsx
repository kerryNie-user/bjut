import { GripVertical } from "lucide-react";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Action } from "./Button";
import "./reorder-list.css";

interface Props<T> {
  "aria-label": string;
  items: readonly T[];
  label: (item: T) => string;
  onChange: (items: T[]) => void;
  children: (item: T) => ReactNode;
}

type Drag = { pointer: number; from: number; origin: number; offset?: number };

export function ReorderList<T extends { id: string }>({
  items,
  label,
  onChange,
  children,
  "aria-label": name,
}: Props<T>) {
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const moved = useRef(false);
  const focus = useRef<number | null>(null);
  const tracking = drag !== null;
  const dragging = drag?.offset !== undefined;

  // A pointer drag need not focus the grip (Safari leaves buttons unfocused).
  useEffect(() => {
    if (!tracking) return;
    const cancel = () => {
      moved.current = true;
      setDrag(null);
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
    };
  }, [tracking]);

  useLayoutEffect(() => {
    if (focus.current === null) return;
    list.current?.children[focus.current]?.querySelector<HTMLButtonElement>(".reorder-handle")?.focus();
    focus.current = null;
  }, [items]);

  function move(from: number, to: number, keyboard = false) {
    if (from === to || to < 0 || to >= items.length) return;
    const next = items.slice();
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    if (keyboard) focus.current = to;
    onChange(next);
  }

  function start(event: PointerEvent<HTMLLIElement>, from: number) {
    if (!event.isPrimary || event.button !== 0 || drag || items.length < 2) return;
    moved.current = false;
    const target = event.target as Element;
    if (target.closest("input, select, textarea, a, button:not(.reorder-handle)")) return;
    if (!target.closest("button")) event.preventDefault();
    target.setPointerCapture(event.pointerId);
    const origin = event.clientY - list.current!.getBoundingClientRect().top;
    setDrag({ pointer: event.pointerId, from, origin });
  }

  // Rows use equal grid tracks. Measure relative to the list so scrolling does
  // not change the drop position. Only a completed drop updates the saved order.
  function update(event: PointerEvent<HTMLLIElement>, release: boolean) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { top, height } = list.current!.getBoundingClientRect();
    const delta = event.clientY - top - drag.origin;
    if ((!moved.current && Math.abs(delta) < 4) || !height) {
      if (release) setDrag(null);
      return;
    }
    moved.current = true;
    const offset = Math.max(
      -drag.from,
      Math.min(items.length - 1 - drag.from, (delta * items.length) / height),
    );
    if (release) {
      setDrag(null);
      move(drag.from, drag.from + Math.round(offset));
    } else setDrag({ ...drag, offset });
  }

  function cancelPointer(event: PointerEvent<HTMLLIElement>) {
    if (drag?.pointer === event.pointerId) setDrag(null);
  }

  function keyboard(event: KeyboardEvent, from: number) {
    if (drag) return;
    const targets: Record<string, number> = {
      ArrowUp: from - 1,
      ArrowDown: from + 1,
      Home: 0,
      End: items.length - 1,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    move(from, targets[event.key]!, true);
  }

  function shift(index: number) {
    if (drag?.offset === undefined) return 0;
    if (drag.from === index) return drag.offset;
    const to = drag.from + Math.round(drag.offset);
    if (index > drag.from && index <= to) return -1;
    if (index < drag.from && index >= to) return 1;
    return 0;
  }

  return (
    <ol className="reorder-list" ref={list} aria-label={name} data-dragging={dragging || undefined}>
      {items.map((item, i) => (
        <li
          key={item.id}
          data-moving={(dragging && drag.from === i) || undefined}
          style={dragging ? { translate: "0 " + shift(i) * 100 + "%" } : undefined}
          onPointerDown={(event) => start(event, i)}
          onPointerMove={(event) => update(event, false)}
          onPointerUp={(event) => update(event, true)}
          onLostPointerCapture={cancelPointer}
          onPointerCancel={cancelPointer}
          onClickCapture={(event) => {
            if (moved.current && event.detail) event.preventDefault();
          }}
        >
          {children(item)}
          <Action
            className="reorder-handle"
            aria-label={"调整" + label(item) + "顺序"}
            aria-keyshortcuts="ArrowUp ArrowDown Home End"
            onKeyDown={(event) => keyboard(event, i)}
          >
            <GripVertical size={18} aria-hidden="true" />
          </Action>
        </li>
      ))}
    </ol>
  );
}
