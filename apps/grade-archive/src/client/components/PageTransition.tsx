import { type ReactNode, useCallback, useContext, useLayoutEffect, useState } from "react";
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
  useLayoutEffect(() => {
    if (phase !== "preparing" || waiting > 0) return;
    const frame = window.requestAnimationFrame(activate);
    return () => window.cancelAnimationFrame(frame);
  }, [phase, waiting, activate]);

  const hidden = phase === "preparing" || phase === "leaving";
  const readiness = phase === "preparing" ? hold : phase === "leaving" ? null : parent;
  return <div className="view-layer" data-phase={phase} data-view={name} inert={hidden} aria-hidden={hidden || undefined}
    onAnimationEnd={event => {
      if (event.target === event.currentTarget) finish(phase);
    }}>
    <PageReadiness.Provider value={readiness}>{content}</PageReadiness.Provider>
  </div>;
}

interface Props {
  name: string;
  children: ReactNode;
  onActivate?: (name: string) => void;
}

export function PageTransition({ name, children, onActivate }: Props) {
  const [current, setCurrent] = useState<View>({ name, content: children });
  const [leaving, setLeaving] = useState<View | null>(null);
  const [entering, setEntering] = useState(false);
  const preparing = current.name !== name;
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
    // Also release the previous tree if CSS animations are cancelled.
    const timeout = window.setTimeout(() => finish("entering"), 650);
    return () => window.clearTimeout(timeout);
  }, [entering, current.name, finish]);

  const layer = (view: View, phase: Phase) => (
    <Layer key={view.name} {...view} phase={phase} activate={activate} finish={finish} />
  );
  return <div className="view-stack" aria-busy={preparing}>
    {leaving && layer(leaving, "leaving")}
    {layer(current, entering ? "entering" : "current")}
    {/* A burst of clicks only stages the latest destination after the old layer sinks. */}
    {preparing && !leaving && layer({ name, content: children }, "preparing")}
  </div>;
}
