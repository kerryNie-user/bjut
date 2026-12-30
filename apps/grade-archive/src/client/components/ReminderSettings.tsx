import { Bell, BellRing, RefreshCw } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { campusRequest, getReminders, reminderSchema } from "../api";
import { useCachedResource } from "../hooks/useCachedResource";
import { pageCache } from "../page-cache";
import { example } from "../runtime";
import { Button, Form, Input, Select, SettingsSection, Switch, useToast } from "./ui";
import "./reminders.css";

type Saved = z.infer<typeof reminderSchema>;
type Field = { enabled: boolean; value: string; unit: string };
type Draft = { lesson: Field; exam: Field };
const cache = pageCache("reminders", reminderSchema);
const units = [
  { value: "1", label: "分钟" },
  { value: "60", label: "小时" },
  { value: "1440", label: "天" },
];
function field(minutes: number | null): Field {
  const factor = minutes && minutes % 1440 === 0 ? 1440 : minutes && minutes % 60 === 0 ? 60 : 1;
  return {
    enabled: minutes !== null,
    value: minutes === null ? "" : String(minutes / factor),
    unit: String(factor),
  };
}
function minutes(draft: Field) {
  if (!draft.enabled) return null;
  const value = Number(draft.value) * Number(draft.unit);
  if (!/^\d+$/.test(draft.value) || !Number.isSafeInteger(value) || value > 0xffffffff) return undefined;
  return value;
}

function ReminderRow({
  name,
  field,
  update,
  disabled,
}: {
  name: string;
  field: Field;
  update: (next: Field) => void;
  disabled: boolean;
}) {
  return (
    <>
      <Switch
        label={name + "提醒"}
        checked={field.enabled}
        disabled={disabled}
        onChange={(enabled) => update({ ...field, enabled })}
      />
      <div className="reminder-delay">
        <span>提前</span>
        <Input
          aria-label={name + "提前时间"}
          disabled={!field.enabled || disabled}
          inputMode="numeric"
          value={field.value}
          placeholder={field.enabled ? "输入时间" : "未开启"}
          autoComplete="off"
          onChange={(event) => update({ ...field, value: event.target.value.normalize("NFKC").trim() })}
        />
        <Select
          aria-label={name + "时间单位"}
          value={field.unit}
          options={units}
          disabled={!field.enabled || disabled}
          onChange={(unit) => update({ ...field, unit })}
        />
      </div>
    </>
  );
}

export function ReminderSettings() {
  const { notify } = useToast();
  const { data, loading, error, reload } = useCachedResource(cache, "", getReminders, true, "提醒设置");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const current = saved ?? data;
  const values = draft ?? {
    lesson: field(current?.lessonMinutes ?? null),
    exam: field(current?.examMinutes ?? null),
  };
  const disabled = !!busy || loading || !current;
  const enabled = current?.lessonMinutes != null || current?.examMinutes != null;
  const invalid =
    minutes(values.lesson) === undefined ? "上课" : minutes(values.exam) === undefined ? "考试" : null;

  async function submit(test = false) {
    if (disabled) return;
    if (!test && invalid) {
      notify({
        kind: "error",
        message: "请为" + invalid + "提醒填写非负整数，0 表示准时提醒",
        operation: "reminders",
      });
      return;
    }
    setBusy(test ? "test" : "save");
    notify({ operation: "reminders", kind: "loading", message: test ? "正在发送测试通知" : "正在保存提醒" });
    try {
      if (test) {
        await campusRequest("/api/reminders/test", {}, z.object({ ok: z.literal(true) }));
        notify({ kind: "success", message: "测试通知已发送", operation: "reminders" });
      } else {
        const next = await campusRequest(
          "/api/reminders",
          { lessonMinutes: minutes(values.lesson), examMinutes: minutes(values.exam) },
          reminderSchema,
        );
        setSaved(next);
        cache.write(next);
        setDraft(null);
        notify({
          kind: "success",
          message: example ? "示例已保存，不会发送系统通知" : "提醒设置已保存",
          operation: "reminders",
        });
      }
    } catch (cause) {
      notify({
        kind: "error",
        message: cause instanceof Error ? cause.message : "系统通知暂时不可用",
        operation: "reminders",
      });
    } finally {
      setBusy(null);
    }
  }
  return (
    <SettingsSection
      id="reminders"
      title="系统通知"
      icon={Bell}
      detail={<span>{example ? "示例不会发送系统通知" : "设为 0 即可准时提醒"}</span>}
    >
      <Form
        className="reminder-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ReminderRow
          name="上课"
          field={values.lesson}
          update={(lesson) => setDraft({ ...values, lesson })}
          disabled={disabled}
        />
        <ReminderRow
          name="考试"
          field={values.exam}
          update={(exam) => setDraft({ ...values, exam })}
          disabled={disabled}
        />
        <div className="reminder-actions">
          <Button
            type="submit"
            variant="primary"
            busy={busy === "save"}
            disabled={disabled || (!draft && !current?.issue)}
          >
            保存提醒
          </Button>
          <Button
            disabled={disabled || !!draft || !enabled || example}
            busy={busy === "test"}
            onClick={() => void submit(true)}
          >
            <BellRing size={15} />
            测试通知
          </Button>
        </div>
      </Form>
      {(error || current?.issue) && (
        <div className="reminder-warning">
          <span>{error ? "提醒设置暂时无法读取" : current?.issue}</span>
          <Button
            onClick={() => {
              setSaved(null);
              reload();
            }}
            disabled={!!busy || loading}
          >
            <RefreshCw size={14} />
            重新检查
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}
