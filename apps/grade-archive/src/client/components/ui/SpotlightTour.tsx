import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Action, Button } from "./Button";
import { placeTour } from "./tour-position";
import "./tour.css";

export type TourStep = { preview: `/example/${string}`; target: string; title: string; hint: string };
type Layout = ReturnType<typeof placeTour> & { step: TourStep };

export function SpotlightTour({ steps, close }: { steps: TourStep[]; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const [index, setIndex] = useState(0);
  const [layout, setLayout] = useState<Layout>();
  const [failed, setFailed] = useState<TourStep>();
  const step = steps[index]!;
  const last = index === steps.length - 1;
  const ready = layout?.step === step;

  useLayoutEffect(() => {
    const node = dialog.current!;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    document.dispatchEvent(new Event("bjut:dialog-open"));
    next.current?.focus({ preventScroll: true });
    return () => node.close?.();
  }, []);

  useLayoutEffect(() => {
    const preview = frame.current!, panel = card.current!, viewport = dialog.current!;
    let target: HTMLElement | undefined;
    let pending: MutationObserver | undefined;
    let expanded: HTMLDetailsElement | null = null;
    let doc: Document | null = null;
    const timeout = window.setTimeout(() => setFailed(step), 5000);

    function measure() {
      if (!target?.isConnected) return;
      const bounds = viewport.getBoundingClientRect();
      doc?.documentElement.toggleAttribute("data-tour-compact", bounds.height < 430);
      const item = target.getBoundingClientRect();
      if (!item.width || !item.height) return;
      // Only the example's scroll container moves. Its controls are never clicked.
      const layer = target.closest<HTMLElement>(".view-layer");
      if (layer) {
        const inset = layer.getBoundingClientRect().top + 16;
        const goal = Math.max(inset, bounds.height * .32 - item.height / 2);
        layer.scrollTop += item.top - goal;
      }
      const position = placeTour(target.getBoundingClientRect(), panel.getBoundingClientRect(), bounds);
      window.clearTimeout(timeout);
      setLayout({ step, ...position });
    }
    const sizes = new ResizeObserver(measure);
    function bind() {
      doc = preview.contentDocument;
      if (!doc?.body || doc.URL === "about:blank") return;
      doc.documentElement.setAttribute("data-tour-preview", "");
      function locate() {
        const el = doc?.querySelector<HTMLElement>(step.target);
        if (!el || el === target) return;
        const fold = el.closest("details");
        if (fold && !fold.open && !el.matches("summary")) {
          expanded = fold;
          fold.open = true;
        }
        if (!el.getClientRects().length) return;
        if (target) {
          sizes.unobserve(target);
          target.removeAttribute("data-guide-current");
        }
        target = el;
        el.setAttribute("data-guide-current", "");
        sizes.observe(el);
        measure();
      }
      pending?.disconnect();
      pending = new MutationObserver(locate);
      pending.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
      locate();
    }
    sizes.observe(panel);
    sizes.observe(viewport);
    preview.addEventListener("load", bind);
    bind();
    return () => {
      preview.removeEventListener("load", bind);
      target?.removeAttribute("data-guide-current");
      if (expanded) expanded.open = false;
      window.clearTimeout(timeout);
      pending?.disconnect();
      sizes.disconnect();
    };
  }, [step]);

  function move(delta: number) {
    setIndex(i => Math.max(0, Math.min(steps.length - 1, i + delta)));
    next.current?.focus({ preventScroll: true });
  }

  return createPortal(
    <dialog ref={dialog} className="tour" aria-label="使用引导" aria-describedby={hintId}
      onCancel={event => { event.preventDefault(); close(); }}
      onKeyDown={event => {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}>
      <iframe key={step.preview} ref={frame} className="tour-preview" title="功能示例" inert
        aria-hidden="true" tabIndex={-1} referrerPolicy="no-referrer" src={step.preview}
        style={{ visibility: ready ? "visible" : "hidden", top: ready ? -layout.shift : 0 }} />
      {ready && <>
        <div aria-hidden="true" className="tour-ring" style={layout.ring} />
        <svg aria-hidden="true" className="tour-arrow" width="100%" height="100%">
          <path d={layout.curve} strokeDasharray="5 6" />
          <path d="M9 -6 L0 0 L9 6" transform={layout.head} />
        </svg>
      </>}
      <div className="tour-card" ref={card} style={layout?.card}>
        <div className="tour-row">
          <strong>{step.title}</strong>
          <Action className="tour-link" onClick={close}>跳过</Action>
        </div>
        <p id={hintId} aria-live="polite" aria-atomic="true">
          <span className="tour-sr">{step.title}。</span>{step.hint}
        </p>
        {!ready && failed === step && <small role="status">暂时无法显示示例，可继续下一步。</small>}
        <div className="tour-row">
          {index > 0 && <Action className="tour-link" onClick={() => move(-1)}>
            <ArrowLeft size={15} aria-hidden="true" />上一步
          </Action>}
          <div className="tour-progress" role="img" aria-label={`第 ${index + 1} 步，共 ${steps.length} 步`}>
            {steps.map((item, i) => <i key={item.target} aria-current={index === i ? "step" : undefined} />)}
          </div>
          <Button variant="primary" ref={next} onClick={() => last ? close() : move(1)}>
            {last ? <>完成<Check size={16} aria-hidden="true" /></> : <>下一步<ArrowRight size={16} aria-hidden="true" /></>}
          </Button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
