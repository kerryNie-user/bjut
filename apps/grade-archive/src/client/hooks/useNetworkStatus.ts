import { onCampusLoginChange } from "../page-cache";
import { example } from "../runtime";
import { useSyncExternalStore } from "react";

import { snapshots, getNetworkStatus, parseNetworkStatus, type NetworkStatus } from "../api";
import { APP_REFRESH_EVENT } from "../startup";
import type { QueryState } from "./useApiQuery";

// All network indicators share a single event stream and snapshot.
const listeners = new Set<() => void>();
let state: QueryState<NetworkStatus> = { status: "loading" };
let timer: ReturnType<typeof setTimeout> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let pending: Promise<void> | null = null;
let queuedRefresh = false;
let generation = 0;
let eventRevision = 0;
let source: EventSource | null = null;
let streamConnected = false;

function publish(next: QueryState<NetworkStatus>) {
  // A live diagnostic is authoritative, even when an older snapshot was online.
  if (next.status === "error") {
    const previous = snapshots.network.read();
    if (previous) next = { status: "success", data: { ...previous, cached: true, checking: false, error: "检查失败" } };
  } else if (next.status === "success" && next.data.checking && next.data.state === "unknown") {
    const previous = snapshots.network.read();
    if (previous && !next.data.error) next = { status: "success", data: {
      ...previous, pause: next.data.pause, trafficMonitor: next.data.trafficMonitor,
      lastLoginCode: next.data.lastLoginCode, lastLoginError: next.data.lastLoginError,
      cached: true, checking: true,
    } };
  } else if (next.status === "success" && !next.data.checking && !next.data.authenticating && !next.data.error && !next.data.cached) {
    snapshots.network.write(next.data);
  }
  state = next;
  for (const listener of listeners) listener();
}

function scheduleFallback() {
  clearTimeout(timer);
  if (listeners.size === 0 || streamConnected) return;
  const delay = state.status === "success" && state.data.checking ? 500 : 30_000;
  timer = setTimeout(() => refresh(), delay);
}

function refresh(force = false): void {
  if (listeners.size === 0) return;
  clearTimeout(timer);
  if (pending) {
    queuedRefresh ||= force;
    return;
  }
  if (force && state.status === "success") {
    publish({ status: "success", data: { ...state.data, checking: true } });
  } else if (force && state.status === "error") {
    publish({ status: "loading" });
  }
  const currentGeneration = generation;
  const revision = eventRevision;
  pending = getNetworkStatus(force).then(
    (data) => {
      // A late HTTP response must not overwrite a newer pushed Wi-Fi transition.
      if (currentGeneration === generation && revision === eventRevision) publish({ status: "success", data });
    },
    (error: unknown) => {
      if (currentGeneration === generation && revision === eventRevision) publish({
        status: "error",
        error: error instanceof Error ? error : new Error(String(error)),
      });
    },
  ).finally(() => {
    if (currentGeneration !== generation) return;
    pending = null;
    if (listeners.size === 0) return;
    if (queuedRefresh) {
      queuedRefresh = false;
      refresh(true);
      return;
    }
    scheduleFallback();
  });
}

function openStream() {
  if (example || typeof EventSource === "undefined" || source !== null) return;
  clearTimeout(reconnectTimer);
  const currentGeneration = generation;
  try {
    const connection = new EventSource("/api/network/events");
    source = connection;
    connection.onopen = () => {
      if (currentGeneration !== generation || source !== connection) return;
      streamConnected = true;
      clearTimeout(timer);
    };
    connection.onmessage = (event) => {
      if (currentGeneration !== generation || source !== connection) return;
      try {
        const data = parseNetworkStatus(JSON.parse(event.data));
        eventRevision++;
        streamConnected = true;
        clearTimeout(timer);
        publish({ status: "success", data });
      } catch {
        // Invalid events cannot become UI state. Keep the HTTP fallback usable.
        streamConnected = false;
        refresh();
      }
    };
    connection.onerror = () => {
      if (currentGeneration !== generation || source !== connection) return;
      streamConnected = false;
      // CONNECTING streams retry themselves. Fatal responses such as 503 can
      // leave EventSource CLOSED, so recreate that connection after a short delay.
      if (connection.readyState === 2) {
        connection.close();
        source = null;
        reconnectTimer = setTimeout(() => {
          if (currentGeneration === generation && listeners.size > 0) openStream();
        }, 5_000);
      }
      refresh();
    };
  } catch {
    source = null;
    streamConnected = false;
  }
}

export function acceptNetworkUpdate(data: NetworkStatus) {
  eventRevision++;
  publish({ status: "success", data });
}
function reload() { refresh(true); }
function getSnapshot() {
  if (state.status === "loading") {
    const data = snapshots.network.read();
    if (data) state = { status: "success", data: { ...data, checking: true, cached: true } };
  }
  return state;
}

let stopWatching: (() => void) | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    stopWatching = onCampusLoginChange(service => {
      if (service !== "network") return;
      eventRevision++;
      publish({ status: "loading" });
      reload();
    });
    window.addEventListener("focus", reload);
    window.addEventListener("online", reload);
    window.addEventListener(APP_REFRESH_EVENT, reload);
    openStream();
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size !== 0) return;
    clearTimeout(timer);
    clearTimeout(reconnectTimer);
    stopWatching?.();
    stopWatching = undefined;
    window.removeEventListener("focus", reload);
    window.removeEventListener("online", reload);
    window.removeEventListener(APP_REFRESH_EVENT, reload);
    generation++;
    source?.close();
    source = null;
    streamConnected = false;
    eventRevision = 0;
    pending = null;
    queuedRefresh = false;
    state = { status: "loading" };
  };
}

export function useNetworkStatus() {
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { state: current, reload };
}
