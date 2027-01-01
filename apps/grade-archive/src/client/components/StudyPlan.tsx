import { Action, Button, Dialog, IconButton } from "./ui";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { campusRequest } from "../api";
import { useCachedResource } from "../hooks/useCachedResource";
import { pageCache } from "../page-cache";
import "./study-plan.css";

const groupSchema = z.object({
  id: z.string(),
  parent: z.string(),
  name: z.string(),
  earned: z.number().nonnegative(),
  required: z.number().nonnegative(),
  passed: z.boolean(),
  leaf: z.boolean(),
});
type Group = z.infer<typeof groupSchema>;
const planSchema = z.object({
  checkedAt: z.string(),
  profile: z.object({ year: z.string().nullable(), major: z.string().nullable() }),
  groups: z.array(groupSchema).nonempty(),
});
const coursesSchema = z.object({
  checkedAt: z.string(),
  group: z.string(),
  courses: z.array(
    z.object({
      name: z.string(),
      code: z.string(),
      type: z.string(),
      credits: z.string(),
      status: z.string(),
      term: z.string(),
    }),
  ),
});
const planCache = pageCache("study-plan", planSchema);
const coursesCache = pageCache("study-records", coursesSchema);
const path = "/api/academic/plan";

function Records({ id }: { id: string }) {
  const records = useCachedResource(coursesCache, id, async () => {
    const data = await campusRequest(path, { group: id }, coursesSchema);
    if (data.group !== id) throw new Error("课程分类已变化，请刷新方案");
    return data;
  }, true, "修读记录");
  return (
    <div className="study-records">
      {records.error && (
        <div className="study-error">
          {records.data ? "上次查询结果" : records.error}
          <Button onClick={records.reload}>重试</Button>
        </div>
      )}
      {!records.data && records.loading && <p>正在读取修读记录…</p>}
      {records.data?.courses.length === 0 && <p>教务未列出该分类的课程</p>}
      {records.data?.courses.map((item, i) => (
        <div className="study-course" key={i}>
          <span>
            {item.name}
            <small>{[item.code, item.type, item.term].filter(Boolean).join(" · ")}</small>
          </span>
          <span>{item.credits ? item.credits + " 学分" : "—"}</span>
          <span className={item.status === "已修" ? "passed" : ""}>{item.status}</span>
        </div>
      ))}
    </div>
  );
}

function PlanNode({ item, groups, level = 0 }: { item: Group; groups: Group[]; level?: number }) {
  const [open, setOpen] = useState(!item.leaf);
  const children = groups.filter((g) => g.parent === item.id);
  const expandable = item.leaf || children.length > 0;
  const Icon = open ? ChevronDown : ChevronRight;
  const remaining = Math.max(0, Number((item.required - item.earned).toFixed(4)));
  const state = item.passed ? "已通过" : remaining ? "还差 " + remaining : "待教务认定";
  return (
    <section className={"study-node" + (level === 0 ? " root" : "")}>
      <Action
        className="study-group"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="study-title">
          {expandable && <Icon size={14} />}
          {item.name}
        </span>
        <span className="study-progress">
          <i style={{ width: (item.required ? Math.min(100, (item.earned / item.required) * 100) : 0) + "%" }} />
        </span>
        <span className="study-values">
          <b>{item.earned}</b>
          {item.required > 0 ? " / " + item.required : ""} 学分
        </span>
        <span className={"study-state" + (item.passed ? " passed" : "")}>{state}</span>
      </Action>
      {open &&
        (item.leaf ? (
          <Records id={item.id} />
        ) : (
          <div className="study-children">
            {children.map((child) => (
              <PlanNode key={child.id} level={level + 1} item={child} groups={groups} />
            ))}
          </div>
        ))}
    </section>
  );
}

export function StudyPlan({ close }: { close: () => void }) {
  const { data, loading, error, reload } = useCachedResource(planCache, "", (force) =>
    campusRequest(path, { refresh: force }, planSchema), true, "培养方案", "Plan",
  );
  const profile = data?.profile;
  const roots = data?.groups.filter((group) => !group.parent) ?? [];
  return (
    <Dialog title="培养方案" close={close} wide>
      <div className="study-meta">
        <span>
          {[profile?.year && profile.year + " 级", profile?.major, "教务 · 学业情况查询"]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span>
          {data &&
            new Date(data.checkedAt).toLocaleString("zh-CN", {
              timeZone: "Asia/Shanghai",
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
            })}
        </span>
        <IconButton aria-label="刷新培养方案" onClick={reload} disabled={loading}>
          <RefreshCw size={15} className={loading ? "spin" : ""} />
        </IconButton>
      </div>
      {error && <p className="study-error">{data ? "刷新失败，保留上次方案" : error}</p>}
      {!data && loading && <p className="learning-empty">正在读取本人培养方案…</p>}
      {roots.map((g) => (
        <PlanNode key={g.id + data!.checkedAt} item={g} groups={data!.groups} />
      ))}
    </Dialog>
  );
}
