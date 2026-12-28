// The shell supplies empty flex/grid slots. Only the slot with a layout box is
// active, so neither the allocator nor the pages need to know about routes or breakpoints.
export class NoticeViewport {
  private slots = new Set<HTMLElement>();
  private observer: ResizeObserver | undefined;
  private layout: (() => void) | undefined;

  register(slot: HTMLElement) {
    this.slots.add(slot);
    this.observer?.observe(slot);
    this.layout?.();
    return () => {
      this.observer?.unobserve(slot);
      this.slots.delete(slot);
      slot.removeAttribute("data-occupied");
      this.layout?.();
    };
  }

  refresh = () => this.layout?.();

  attach(region: HTMLElement, measure: (width: number, resizing: boolean) => void) {
    const update = (resizing: boolean) => {
      const slot = [...this.slots].find((element) => element.getClientRects().length);
      for (const item of this.slots) item.toggleAttribute("data-occupied", item === slot);
      const box = slot?.getBoundingClientRect();
      // The welcome screen and standalone controls have no shell.
      const viewport = document.documentElement.clientWidth || window.innerWidth;
      const gutter = Math.min(24, Math.max(14, viewport * 0.02));
      const right = Math.floor(Math.min(viewport, box?.right ?? viewport - gutter));
      const left = Math.ceil(Math.max(0, box?.left ?? gutter));
      const width = Math.max(0, right - left);
      region.style.top = Math.max(12, Math.round(box?.top ?? gutter)) + "px";
      region.style.left = left + "px";
      // Let the browser follow the right edge even before it delivers a resize event.
      region.style.right = viewport - right + "px";
      measure(width, resizing);
    };
    const refresh = () => update(false);
    const resize = () => update(true);
    this.layout = refresh;
    if (typeof ResizeObserver !== "undefined") {
      this.observer = new ResizeObserver(resize);
      for (const slot of this.slots) this.observer.observe(slot);
    }
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", refresh, { passive: true });
    refresh();
    return () => {
      this.layout = undefined;
      this.observer?.disconnect();
      this.observer = undefined;
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", refresh);
      for (const slot of this.slots) slot.removeAttribute("data-occupied");
    };
  }
}
