import { useLayoutEffect, useRef, type RefObject } from "react";

const margin = 12;
const gap = 8;

export class AnchoredPopup {
  constructor(
    private anchor: HTMLElement,
    private popup: HTMLElement,
    private close: () => void,
    private maxHeight: number,
  ) {}

  private outside = (event: Event) => {
    if (event.target instanceof Node && !this.anchor.contains(event.target) && !this.popup.contains(event.target))
      this.close();
  };

  place = () => {
    const box = this.anchor.getBoundingClientRect();
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0,
      top = viewport?.offsetTop ?? 0;
    const right = left + (viewport?.width ?? window.innerWidth),
      bottom = top + (viewport?.height ?? window.innerHeight);
    if (box.bottom < top || box.top > bottom || box.right < left || box.left > right) {
      this.close();
      return;
    }
    const width = Math.max(0, right - left - 2 * margin);
    const list = this.popup;
    list.style.minWidth = Math.min(width, box.width) + "px";
    list.style.maxWidth = width + "px";
    const above = box.top - top - gap - margin,
      below = bottom - box.bottom - gap - margin;
    const up = below < Math.min(list.scrollHeight, this.maxHeight) && above > below;
    list.style.maxHeight = Math.min(this.maxHeight, Math.max(0, up ? above : below)) + "px";
    list.style.top = (up ? box.top - gap - list.offsetHeight : box.bottom + gap) + "px";
    list.style.left = Math.max(left + margin, Math.min(box.left, right - list.offsetWidth - margin)) + "px";
  };

  attach() {
    this.place();
    const viewport = window.visualViewport;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(this.place) : null;
    observer?.observe(this.anchor);
    observer?.observe(this.popup);
    window.addEventListener("resize", this.place);
    window.addEventListener("scroll", this.place, true);
    viewport?.addEventListener("resize", this.place);
    viewport?.addEventListener("scroll", this.place);
    document.addEventListener("pointerdown", this.outside, true);
    document.addEventListener("focusin", this.outside);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", this.place);
      window.removeEventListener("scroll", this.place, true);
      viewport?.removeEventListener("resize", this.place);
      viewport?.removeEventListener("scroll", this.place);
      document.removeEventListener("pointerdown", this.outside, true);
      document.removeEventListener("focusin", this.outside);
    };
  }
}

export function useAnchoredPopup(
  trigger: RefObject<HTMLElement | null>,
  popup: RefObject<HTMLElement | null>,
  open: boolean,
  close: () => void,
  layoutKey: number | string,
  maxHeight = 288,
) {
  const onClose = useRef(close);
  useLayoutEffect(() => {
    onClose.current = close;
  });
  useLayoutEffect(() => {
    if (open && trigger.current && popup.current)
      return new AnchoredPopup(trigger.current, popup.current, () => onClose.current(), maxHeight).attach();
  }, [open, layoutKey, maxHeight, trigger, popup]);
}

// The browser's top layer makes body portals inert while a native dialog is open.
export function popupRoot(trigger: RefObject<HTMLElement | null>) {
  return trigger.current?.closest("dialog") ?? document.body;
}
