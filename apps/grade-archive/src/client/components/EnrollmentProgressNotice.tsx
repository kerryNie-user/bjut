import { LoaderCircle } from "lucide-react";
import { useEffect } from "react";
import { enrollmentEvent, type EnrollmentEvent, type EnrollmentProgress } from "../../domain/enrollment";
import { getEnrollment } from "../api";
import { example } from "../runtime";
import { PageLink, ProgressMeter, ProgressNotice } from "./ui";

type Props = {
  loading: EnrollmentProgress;
  source: string;
  receive: (event: EnrollmentEvent) => void;
};

export default function EnrollmentProgressNotice({ loading, source, receive }: Props) {
  useEffect(() => {
    if (!source) return;
    let disposed = false;
    let stream: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Report progress from the local service when streaming is unavailable.
    async function pollLoad() {
      if (disposed) return;
      try {
        const snapshot = await getEnrollment();
        if (!disposed && snapshot.loading) receive(snapshot.loading);
      } catch { /* The pending command reports failure or reconnects. */ }
      if (!disposed) timer = setTimeout(pollLoad, example ? 140 : 550);
    }
    function fallback() {
      stream?.close();
      if (!disposed && source === "loading") {
        clearTimeout(timer);
        timer = setTimeout(pollLoad, example ? 80 : 300);
      }
    }
    if (example || typeof EventSource === "undefined") fallback();
    else {
      try {
        stream = new EventSource("/api/enrollment/events");
        stream.onmessage = e => {
          if (disposed) return;
          let value: unknown;
          try { value = JSON.parse(e.data); } catch { return; }
          const result = enrollmentEvent.safeParse(value);
          if (!result.success) return;
          const event = result.data;
          if (event.kind === "idle" && source === "loading") return;
          receive(event);
        };
        stream.onerror = fallback;
      } catch { fallback(); }
    }
    return () => {
      disposed = true;
      stream?.close();
      clearTimeout(timer);
    };
  }, [source, receive]);

  return <ProgressNotice operation="enrollment" label={loading.message}>
    <PageLink className="enroll-progress" href="/enrollment" title={loading.message}>
      <LoaderCircle size={15} className="enroll-spin" aria-hidden="true" />
      <span role="status" className="enroll-progress-text">{loading.message}</span>
      {loading.total > 0 && <>
        <span className="enroll-progress-count">{loading.completed}/{loading.total}</span>
        <ProgressMeter aria-label="教学班加载进度" max={loading.total} value={loading.completed} />
      </>}
    </PageLink>
  </ProgressNotice>;
}
