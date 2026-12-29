import type { ReactNode } from "react";
import { NoticeViewport } from "./NoticeViewport";

export type ToastRequest = {
  kind: "success" | "error" | "info";
  message: string;
  // Success may supersede a previous error from the same operation, never unrelated feedback.
  operation?: string;
  action?: { label: string; href: string } | { label: string; run: () => void };
};
export type Notice = ToastRequest & { id: number; progress?: ReactNode };

// One store per app root. Progress changes only re-render the notification layer.
export class NotificationCenter {
  readonly viewport = new NoticeViewport();
  private sequence = 0;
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
    const active = request.operation
      ? this.items.filter((item) => item.operation !== request.operation)
      : this.items;
    this.publish([...active, { ...request, id: ++this.sequence }]);
  };

  progress = (id: number | undefined, children: ReactNode) => {
    const key = id ?? ++this.sequence;
    const entry: Notice = { id: key, kind: "info", message: "", progress: children };
    this.publish(
      id === undefined ? [...this.items, entry] : this.items.map((item) => (item.id === id ? entry : item)),
    );
    return key;
  };

  dismiss = (id: number) => {
    if (this.items.some((item) => item.id === id)) this.publish(this.items.filter((item) => item.id !== id));
  };

  dismissOperation = (operation: string) => {
    const remaining = this.items.filter(item => item.operation !== operation);
    if (remaining.length !== this.items.length) this.publish(remaining);
  };
}
