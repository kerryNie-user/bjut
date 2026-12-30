import { CircleAlert, CircleCheck, Info, LoaderCircle, X } from "lucide-react";
import { createPortal, flushSync } from "react-dom";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Action } from "./Button";
import { PopupButton } from "./PopupButton";
import { PageLink } from "./PageLink";
import { NotificationCenter, type Notice } from "./NotificationCenter";
import { moreWidth, noticeGap, NoticeAllocator, type NoticeSpace } from "./NoticeAllocator";
import "./toast.css";

const duration = 4000;
const icons = { success: CircleCheck, error: CircleAlert, info: Info, loading: LoaderCircle };
const ToastContext = createContext<NotificationCenter | null>(null);

// Slots participate in normal layout. A page only needs to publish a notification.
export function NoticeSlot({ className }: { className: string }) {
  const { viewport } = useToast();
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => viewport.register(slot.current!), [viewport]);
  useLayoutEffect(viewport.refresh);
  return <div className={"notice-slot " + className} ref={slot} aria-hidden="true" />;
}

export function ProgressNotice({ children, operation, label }: { children: ReactNode; operation?: string; label?: string }) {
  const { progress, dismissProgress } = useToast();
  const id = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    id.current = progress(id.current, children, operation, label);
  }, [children, progress, operation, label]);
  useLayoutEffect(
    () => () => {
      if (id.current !== undefined) dismissProgress(id.current);
      id.current = undefined;
    },
    [dismissProgress],
  );
  return null;
}

function Message({ item }: { item: Notice }) {
  const { dismiss } = useToast();
  const Icon = icons[item.kind];
  const action = item.action;
  const close = () => dismiss(item.id);
  const label = <span className="toast-message">{item.message}</span>;
  const content = (
    <>
      {label}
      <span className="toast-action">{action?.label}</span>
    </>
  );
  return (
    <>
      <Icon size={17} aria-hidden="true" />
      {!action ? (
        label
      ) : "href" in action ? (
        <PageLink className="toast-link" aria-label={action.label} href={action.href} onClick={close}>
          {content}
        </PageLink>
      ) : (
        <Action
          className="toast-link"
          aria-label={action.label}
          onClick={() => {
            close();
            action.run();
          }}
        >
          {content}
        </Action>
      )}
    </>
  );
}

function ToastItem({
  item,
  position,
  paused,
}: {
  item: Notice;
  position: NoticeSpace | undefined;
  paused: boolean;
}) {
  const { dismiss } = useToast();
  const visible = !!position && item.progress === undefined && item.kind !== "loading";
  const revision = useRef(item.revision);
  const remaining = useRef(duration);
  useEffect(() => {
    if (revision.current !== item.revision) {
      revision.current = item.revision;
      remaining.current = duration;
    }
    if (!visible) {
      remaining.current = duration;
      return;
    }
    if (paused) return;
    const start = performance.now();
    const timer = window.setTimeout(() => dismiss(item.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(0, remaining.current - (performance.now() - start));
    };
  }, [dismiss, item.id, item.revision, visible, paused]);

  if (item.progress !== undefined)
    return position ? (
      <div className="progress-notice" data-notice={item.id} style={position}>
        {item.progress}
      </div>
    ) : null;
  const width = position?.width ?? Infinity;
  return (
    <div
      className={"toast " + item.kind}
      role={item.kind === "error" ? "alert" : "status"}
      data-notice={item.id}
      data-transition={item.previous ? "result" : undefined}
      data-queued={position ? undefined : true}
      inert={!position}
      aria-hidden={!position || undefined}
      title={item.message}
      data-compact={width < 148 ? "small" : width < 200 ? "medium" : undefined}
      style={{ ...position, animationDuration: duration + "ms" }}
    >
      {item.previous && <span key={"old-" + item.revision} aria-hidden="true" className="toast-previous" data-label={item.previous} />}
      <Message key={item.revision} item={item} />
    </div>
  );
}

function MoreNotices({
  items,
  right,
  onOpenChange,
}: {
  items: readonly Notice[];
  right: number;
  onOpenChange: (open: boolean) => void;
}) {
  const { dismiss } = useToast();
  return (
    <div
      className="notice-overflow"
      style={{ width: "calc(100% - " + right + "px)", minWidth: "min(100%, " + moreWidth + "px)" }}
    >
      <PopupButton
        className="notice-more"
        style={{ width: moreWidth }}
        aria-label={`更多通知（${items.length} 条）`}
        title={`还有 ${items.length} 条通知`}
        layoutKey={items.length + "/" + right}
        onOpenChange={onOpenChange}
        panelLabel="更多通知"
        panelClass="notice-list"
        maxHeight={340}
        panel={items.map((item) =>
          item.progress !== undefined ? (
            <div key={item.id} className="progress-notice">
              {item.progress}
            </div>
          ) : (
            <div key={item.id} className={"notice-row " + item.kind}>
              <Message item={item} />
              <Action
                className="notice-close"
                aria-label={"关闭通知 " + item.message}
                onClick={() => dismiss(item.id)}
              >
                <X size={14} aria-hidden="true" />
              </Action>
            </div>
          ),
        )}
      >
        <span aria-hidden="true">…</span>
      </PopupButton>
    </div>
  );
}

// A longer title can compress a card or fold it into the overflow control.
// Only animate inside the new bounds, never across the title being revealed.
function pressEdge(node: HTMLElement | null) {
  if (!node?.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  node.animate(
    [
      { scale: "1", boxShadow: "var(--relief-up)" },
      { scale: ".97 .93", boxShadow: "var(--relief-flat)", offset: 0.24 },
      { scale: ".945 .86", boxShadow: "var(--relief-down)", offset: 0.43 },
      { scale: ".97 .96", boxShadow: "var(--relief-flat)", offset: 0.63 },
      { scale: "1", boxShadow: "var(--relief-up)" },
    ],
    { duration: 365, easing: "ease-in-out" },
  );
}

function ToastStack({ items, center }: { items: readonly Notice[]; center: NotificationCenter }) {
  const root = useRef<HTMLDivElement>(null);
  const [allocator] = useState(() => new NoticeAllocator());
  const [positions, setPositions] = useState<ReadonlyMap<number, NoticeSpace>>(() => new Map());
  const previous = useRef(positions);
  const [inspecting, setInspecting] = useState(false);
  useLayoutEffect(() => {
    const raise = () => {
      const region = root.current;
      if (!region?.showPopover || !region.isConnected) return;
      if (region.matches(":popover-open")) region.hidePopover();
      region.showPopover();
    };
    document.addEventListener("bjut:dialog-open", raise);
    return () => document.removeEventListener("bjut:dialog-open", raise);
  }, []);
  useLayoutEffect(() => {
    const region = root.current!;
    if (typeof region.showPopover === "function" && !region.matches(":popover-open")) region.showPopover();
    const nodes = new Map(
      Array.from(region.querySelectorAll<HTMLElement>(".toast[data-notice]"), (node) => [
        Number(node.dataset.notice),
        node,
      ]),
    );
    const requests = items.map((item) => {
      if (item.progress !== undefined) return { id: item.id, width: 432, minWidth: 128, progress: true };
      const node = nodes.get(item.id)!;
      if (node.dataset.measured !== String(item.revision)) {
        const width = node.style.width;
        node.style.width = "max-content";
        node.dataset.desiredWidth = String(Math.min(430, (node.offsetWidth || 180) + 1));
        node.dataset.measured = String(item.revision);
        node.style.width = width;
      }
      return { id: item.id, width: Number(node.dataset.desiredWidth), changed: !!item.previous };
    });
    let lastWidth = -1;
    return center.viewport.attach(region, (width, resizing) => {
      if (lastWidth === width) return;
      lastWidth = width;
      const urgent = items.filter(item => item.foreground).at(-1);
      const next = allocator.layout(width, requests, urgent?.id);
      // ResizeObserver runs just before paint. Commit folded cards in that same frame.
      if (resizing) flushSync(() => setPositions(next));
      else setPositions(next);
    });
  }, [items, allocator, center]);
  useLayoutEffect(() => {
    const prior = previous.current;
    if (prior === positions) return;
    previous.current = positions;
    let collapsed = false;
    for (const { id } of items) {
      const before = prior.get(id);
      if (!before) continue;
      const after = positions.get(id);
      if (!after) collapsed = true;
      else if (before.width - after.width >= noticeGap)
        pressEdge(root.current!.querySelector<HTMLElement>('[data-notice="' + id + '"]'));
    }
    if (collapsed) pressEdge(root.current!.querySelector(".notice-more"));
  }, [positions, items]);
  const folded = items.filter((item) => !positions.has(item.id));
  const edge = Math.max(0, ...Array.from(positions.values(), (slot) => slot.right + slot.width));
  return (
    <div
      ref={root}
      popover={typeof HTMLElement.prototype.showPopover === "function" ? "manual" : undefined}
      className="toast-region"
      aria-label="操作反馈"
    >
      <div className="notice-track" data-paused={inspecting || undefined} style={{ marginLeft: moreWidth }}>
        {items.map((item) => (
          <ToastItem key={item.id} item={item} position={positions.get(item.id)} paused={inspecting} />
        ))}
      </div>
      {folded.length > 0 && (
        <MoreNotices items={folded} onOpenChange={setInspecting} right={edge ? edge + noticeGap : 0} />
      )}
    </div>
  );
}

function NotificationLayer({ center }: { center: NotificationCenter }) {
  const items = useSyncExternalStore(center.subscribe, center.snapshot);
  return items.length ? createPortal(<ToastStack items={items} center={center} />, document.body) : null;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [center] = useState(() => new NotificationCenter());
  return (
    <ToastContext.Provider value={center}>
      {children}
      <NotificationLayer center={center} />
    </ToastContext.Provider>
  );
}

export const useOptionalToast = () => useContext(ToastContext);

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast 必须在 ToastProvider 内使用");
  return context;
}

// Automatic reads end quietly. Only a refresh started by the user needs a receipt.
export function useQueryNotice(operation: string, loading: boolean, label: string, error?: string) {
  const { begin } = useToast();
  const finish = useRef<ReturnType<typeof begin> | null>(null);
  const receipt = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (loading) finish.current ??= begin(operation, label, !!receipt.current);
    else if (finish.current) {
      finish.current(error ? { kind: "error", message: error } : receipt.current);
      finish.current = null;
      receipt.current = undefined;
    }
  }, [begin, operation, loading, label, error]);
  useEffect(() => () => {
    finish.current?.();
    finish.current = null;
    receipt.current = undefined;
  }, [operation]);
  return (reload: () => void, success: string) => {
    receipt.current = success;
    reload();
  };
}
