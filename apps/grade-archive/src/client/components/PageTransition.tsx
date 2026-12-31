import { type ReactNode, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { PageReadiness } from "../hooks/usePageLoading";
import "../page-transition.css";

type View = { name: string; content: ReactNode };
type Phase = "preparing" | "entering" | "leaving" | "current";
type LayerProps = View & { phase: Phase; activate: () => void; finish: (phase: Phase) => void };

function Layer({ name, content, phase, activate, finish }: LayerProps) {
  const parent = useContext(PageReadiness);
  const [waiting, setWaiting] = useState(0);
  const hold = useCallback(() => {
    setWaiting(n => n + 1);
    return () => setWaiting(n => n - 1);
  }, []);
  // Coalesce a fast local read with the first paint. A slow server can never
  // keep the outgoing route visible. Child renders must not reset the deadline.
  const latest = useRef(activate);
  useLayoutEffect(() => { latest.current = activate; }, [activate]);
  useLayoutEffect(() => {
    if (phase !== "preparing") return;
    const deadline = window.setTimeout(() => latest.current(), 120);
    return () => window.clearTimeout(deadline);
  }, [phase]);
  useLayoutEffect(() => {
    if (phase !== "preparing" || waiting > 0) return;
    const frame = window.requestAnimationFrame(() => latest.current());
    return () => window.cancelAnimationFrame(frame);
  }, [phase, waiting]);

  const hidden = phase === "preparing" || phase === "leaving";
  const readiness = phase === "preparing" ? hold : phase === "leaving" ? null : parent;
  return <div className="view-layer" data-phase={phase} data-view={name} inert={hidden} aria-hidden={hidden || undefined}
    onAnimationEnd={event => {
      if (event.target === event.currentTarget) finish(phase);
    }}>
    <PageReadiness.Provider value={readiness}>{content}</PageReadiness.Provider>
  </div>;
}

export interface PageMotion {
  matches: (from: string, to: string) => boolean;
  play: (stack: HTMLElement, finish: () => void) => () => void;
}

interface Props {
  name: string;
  children: ReactNode;
  onActivate?: (name: string) => void;
  motion?: PageMotion;
}

export function PageTransition({ name, children, onActivate, motion }: Props) {
  const stack = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<View>({ name, content: children });
  const [leaving, setLeaving] = useState<View | null>(null);
  const [entering, setEntering] = useState(false);
  const preparing = current.name !== name;
  const shared = entering && leaving && motion?.matches(leaving.name, current.name) ? motion : null;
  // Keep the latest filters and edits in the departing view.
  if (!preparing && current.content !== children) setCurrent({ name, content: children });

  const finish = useCallback((phase: Phase) => {
    setLeaving(null);
    if (phase === "entering") setEntering(false);
  }, []);
  const activate = useCallback(() => {
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    setEntering(!reduce);
    setLeaving(reduce ? null : current);
    setCurrent({ name, content: children });
    onActivate?.(name);
  }, [name, children, current, onActivate]);

  useLayoutEffect(() => {
    if (!entering) return;
    const complete = () => finish("entering");
    const stop = shared && stack.current ? shared.play(stack.current, complete) : null;
    // Also release the previous tree if CSS animations are cancelled.
    const timeout = window.setTimeout(complete, 650);
    return () => { window.clearTimeout(timeout); stop?.(); };
  }, [entering, current.name, finish, shared]);

  const layer = (view: View, phase: Phase) => (
    <Layer key={view.name} {...view} phase={phase} activate={activate} finish={finish} />
  );
  return <div ref={stack} className="view-stack" data-shared={shared ? "" : undefined} aria-busy={preparing}>
    {leaving && layer(leaving, "leaving")}
    {layer(current, entering ? "entering" : "current")}
    {/* A burst of clicks only stages the latest destination after the old layer sinks. */}
    {preparing && !leaving && layer({ name, content: children }, "preparing")}
  </div>;
}
