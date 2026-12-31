import type { PageMotion } from "./components/PageTransition";

// Measure both live grids after the destination has data. The enrollment
// calendar can be a different semester, so only the outer bounds are shared.
function board(layer: HTMLElement) {
  const candidates = layer.querySelectorAll<HTMLElement>(".tt-desktop, .tt-mobile, .class-week");
  return Array.from(candidates).find(node => node.offsetWidth && node.offsetHeight);
}

function mapRect(from: DOMRect, to: DOMRect) {
  return `translate(${to.x - from.x}px,${to.y - from.y}px) scale(${to.width / from.width},${to.height / from.height})`;
}

export const timetableMotion: PageMotion = {
  matches: (from, to) =>
    (from === "/timetable" && to === "/enrollment") || (from === "/enrollment" && to === "/timetable"),
  play(stack, finish) {
    const old = stack.querySelector<HTMLElement>(':scope > [data-phase="leaving"]')!;
    const next = stack.querySelector<HTMLElement>(':scope > [data-phase="entering"]')!;
    const source = board(old);
    const target = board(next);
    const animations: Animation[] = [];
    if (!old.animate) {
      finish();
      return () => {};
    }
    const duration = source && target ? 520 : 220;
    const reveal = source && target && CSS.supports("mask-image", "linear-gradient(black, transparent)");
    if (source && target) {
      const a = source.getBoundingClientRect();
      const b = target.getBoundingClientRect();
      const travel = { duration, easing: "cubic-bezier(.29, 0, .2, 1)", fill: "both" as const };
      const origin = { transformOrigin: "0 0" };
      animations.push(
        source.animate([{ ...origin, transform: "none" }, { ...origin, transform: mapRect(a, b) }], travel),
        target.animate([{ ...origin, transform: mapRect(b, a) }, { ...origin, transform: "none" }], travel),
      );
      if (reveal) {
        // 同一位置只保留一套课名。细窄的过渡边随表格缩放移动，切回时反向展开。
        const shrinking = source.matches(".tt-desktop, .tt-mobile");
        const mask = {
          maskImage: shrinking
            ? "linear-gradient(100deg,transparent 46%,black 54%)"
            : "linear-gradient(100deg,black 46%,transparent 54%)",
          maskSize: "300% 140%",
          maskRepeat: "no-repeat",
        };
        const left = { ...mask, maskPosition: "100% 50%" };
        const right = { ...mask, maskPosition: "0% 50%" };
        animations.push(source.animate(shrinking ? [left, right] : [right, left], {
          delay: duration * .25, duration: duration * .55, fill: "forwards", easing: "ease-in-out",
        }));
        const panel = stack.querySelector(".enroll-calendar");
        if (panel) {
          const style = getComputedStyle(panel);
          const surface = { backgroundColor: style.backgroundColor, boxShadow: style.boxShadow };
          const flat = { backgroundColor: "transparent", boxShadow: "none" };
          animations.push(panel.animate(shrinking ? [flat, surface] : [surface, flat],
            { duration: duration * .32, delay: shrinking ? duration * .56 : 0, fill: "both" }));
        }
      }
    }
    // Keep the moving surface opaque until the other grid is underneath it.
    // Only the surrounding controls enter separately, without a page wipe.
    const controls = ".tt-toolbar, .tt-meta, .tt-unscheduled, .tt-week-empty, .enrollment-page > :not(.enroll-calendar), .enroll-calendar > header, .class-side";
    old.querySelectorAll(controls).forEach(el => animations.push(
      el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: duration * .32, fill: "forwards" }),
    ));
    next.querySelectorAll(controls).forEach(el => animations.push(
      el.animate([{ opacity: 0, transform: "translateY(7px)" }, { opacity: 1, transform: "none" }],
        { duration: duration * .53, delay: duration * .47, fill: "backwards", easing: "ease-out" }),
    ));
    const fade = { duration, fill: "both" as const };
    const exit = old.animate([{ opacity: 1 }, { opacity: 1, offset: reveal ? .8 : .38 }, { opacity: 0 }], fade);
    animations.push(exit, next.animate([{ opacity: 0 }, { opacity: 1, offset: reveal ? .25 : .38 }, { opacity: 1 }], fade));
    // Use one document timestamp for both grids and their masks, including a delayed first paint.
    const start = document.timeline.currentTime;
    if (start !== null) for (const animation of animations) animation.startTime = start;
    exit.onfinish = finish;
    window.addEventListener("resize", finish, { once: true });
    return () => {
      window.removeEventListener("resize", finish);
      exit.onfinish = null;
      animations.forEach(animation => animation.cancel());
    };
  },
};
