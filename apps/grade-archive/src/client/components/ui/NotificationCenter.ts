import type { ReactNode } from "react";
import { NoticeViewport } from "./NoticeViewport";

export type ToastRequest = {
  kind: "success" | "error" | "info" | "loading";
  message: string;
  // Success may supersede a previous error from the same operation, never unrelated feedback.
  operation?: string;
  foreground?: boolean;
  action?: { label: string; href: string } | { label: string; run: () => void };
};
export type Notice = ToastRequest & { id: number; revision: number; previous?: string; progress?: ReactNode };

// One store per app root. Progress changes only re-render the notification layer.
export class NotificationCenter {
  readonly viewport = new NoticeViewport();
  private sequence = 0;
  private pendingReads = new Map<string, number>();
  private items: readonly Notice[] = [];
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  snapshot = () => this.items;

  private publish(items: Notice[]) {
    this.items = items;
    this.listeners.forEach((listener) => listener());
  }

  notify = (request: ToastRequest) => {
    if (request.operation) this.pendingReads.delete(request.operation);
    const current = request.operation && this.items.find(item => item.operation === request.operation);
    const revision = ++this.sequence;
    if (current) {
      const previous = current.kind === "loading" && request.kind !== "loading" ? current.message : undefined;
      const next = { ...request, foreground: request.foreground ?? current.foreground ?? false, id: current.id, revision, ...(previous && { previous }) };
      this.publish(this.items.map(item => item === current ? next : item));
    } else {
      this.publish([...this.items, { ...request, id: revision, revision }]);
    }
  };

  // Each completion belongs to one invocation. A late query cannot finish its replacement.
  begin = (operation: string, message: string, foreground = true) => {
    // Automatic reads stay out of the notice queue. A newer request, including
    // a manual retry, supersedes any pending background error for this operation.
    if (!foreground) {
      const revision = ++this.sequence;
      this.pendingReads.set(operation, revision);
      return (result?: string | Omit<ToastRequest, "operation">) => {
        if (this.pendingReads.get(operation) !== revision) return;
        this.pendingReads.delete(operation);
        if (result && typeof result !== "string" && result.kind === "error") {
          this.notify({ operation, ...result });
        }
      };
    }
    this.notify({ operation, kind: "loading", message, foreground });
    const revision = this.sequence;
    return (result?: string | Omit<ToastRequest, "operation">) => {
      const item = this.items.find(entry => entry.revision === revision);
      if (!item) return;
      if (!result) this.dismiss(item.id);
      else this.notify({ operation, ...(typeof result === "string" ? { kind: "success" as const, message: result } : result) });
    };
  };

  progress = (id: number | undefined, children: ReactNode, operation?: string, label = "") => {
    const current = this.items.find(item => id !== undefined ? item.id === id : operation && item.operation === operation);
    if (id !== undefined && current?.progress === undefined) return id;
    const key = current?.id ?? ++this.sequence;
    const entry: Notice = { id: key, revision: key, kind: "loading", message: label, progress: children, ...(operation && { operation }) };
    this.publish(current ? this.items.map(item => item === current ? entry : item) : [...this.items, entry]);
    return key;
  };

  dismissProgress = (id: number) => {
    if (this.items.some(item => item.id === id && item.progress !== undefined)) this.dismiss(id);
  };

  dismiss = (id: number) => {
    if (this.items.some((item) => item.id === id)) this.publish(this.items.filter((item) => item.id !== id));
  };

  dismissOperation = (operation: string) => {
    this.pendingReads.delete(operation);
    const remaining = this.items.filter(item => item.operation !== operation);
    if (remaining.length !== this.items.length) this.publish(remaining);
  };
}
