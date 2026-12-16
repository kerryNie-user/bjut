import { Clock3 } from "lucide-react";
import { useState } from "react";
import "./time-field.css";

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const two = (value: number) => String(value).padStart(2, "0");

export function TimeField({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? value;

  function edit(raw: string) {
    const cleaned = raw.normalize("NFKC").trim();
    const next = cleaned.replace(/^(\d{2})(\d{1,2})$/, "$1:$2");
    if (clock.test(next)) {
      setDraft(null);
      onChange(next);
    } else {
      setDraft(next);
    }
  }

  return (
    <span className="time-field">
      <Clock3 size={16} aria-hidden="true" />
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="HH:mm"
        required
        value={text}
        aria-invalid={draft !== null && !clock.test(text)}
        onChange={event => edit(event.target.value)}
        onFocus={event => event.target.select()}
        onBlur={() => {
          const normalized = text.replace(/^(\d):/, "0$1:");
          if (clock.test(normalized) && normalized !== value) onChange(normalized);
          setDraft(null);
        }}
        onKeyDown={event => {
          if (event.key === "Escape") { setDraft(null); return; }
          if (event.key === "Enter") { event.currentTarget.blur(); return; }
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const field = event.currentTarget;
          const index = (field.selectionStart ?? 0) > 2 ? 3 : 0;
          const limit = index ? 60 : 24;
          const part = Number(value.slice(index, index + 2));
          const next = (part + (event.key === "ArrowUp" ? 1 : -1) + limit) % limit;
          edit(value.slice(0, index) + two(next) + value.slice(index + 2));
          queueMicrotask(() => field.setSelectionRange(index, index + 2));
        }}
      />
    </span>
  );
}
