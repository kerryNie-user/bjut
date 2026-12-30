import { useEffect, useState } from "react";
import { z } from "zod";
import { Check } from "lucide-react";
import { campusRequest } from "../api";
import { Action, Button, Dialog, useToast } from "./ui";

const reserved = z.object({ name: z.string(), period: z.string().optional() }).nullable();
const plans = z.object({
  revision: z.string(),
  reserved,
  canBook: z.boolean(),
  canCancel: z.boolean(),
  choices: z.array(z.object({ id: z.string(), name: z.string(), description: z.string() })),
});

export function PlanDialog({ close, refresh }: { close: () => void; refresh: () => void }) {
  const { begin } = useToast();
  const [data, setData] = useState<z.infer<typeof plans>>();
  const [target, select] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const finish = begin("plans", "正在查询可选套餐");
    setFailed(false);
    queueMicrotask(() => {
      if (!active) return;
      void campusRequest("/api/network/plans", {}, plans).then(
        (next) => {
          if (!active) return;
          setData(next);
          finish(next.canBook ? "可选套餐已更新" : { kind: "info", message: "自助服务暂未开放套餐办理" });
        },
        (cause) => {
          if (!active) return;
          setFailed(true);
          finish({ kind: "error", message: cause instanceof Error ? cause.message : "套餐查询失败" });
        },
      );
    });
    return () => {
      active = false;
      finish();
    };
  }, [begin, attempt]);

  const choice = data?.choices.find((item) => item.id === target);
  const current = data?.reserved;
  async function submit() {
    if (busy || !data || target === null) return;
    setBusy(true);
    const finish = begin("plans", "正在办理并核对下月套餐");
    try {
      const { reserved: next } = await campusRequest(
        "/api/network/plans/change",
        { plan: target, revision: data.revision, confirm: true },
        z.object({ reserved }),
      );
      finish(next ? "已预约" + next.name : "已取消下月预约");
      close();
    } catch (cause) {
      finish({ kind: "error", message: cause instanceof Error ? cause.message : "请核对下月套餐" });
      select(null);
      setData(undefined);
      setFailed(true);
    } finally {
      setBusy(false);
      refresh();
    }
  }

  return (
    <Dialog
      title={target === null ? "修改下月套餐" : choice ? "确认预约" : "取消下月预约"}
      close={() => {
        if (!busy) close();
      }}
    >
      {failed && <Button onClick={() => retry((n) => n + 1)}>刷新套餐</Button>}
      {data &&
        (target === null ? (
          <>
            {current && (
              <p className="plan-current">
                已预约 · {current.name}　{current.period}
              </p>
            )}
            <div className="plan-list">
              {data.choices.map((item) => (
                <Action
                  key={item.id}
                  onClick={() => select(item.id)}
                  disabled={!data.canBook || item.name === current?.name}
                >
                  <strong>
                    {item.name}
                    {item.name === current?.name && <Check size={16} aria-hidden="true" />}
                  </strong>
                  <span>{item.description}</span>
                </Action>
              ))}
            </div>
            {data.canCancel && (
              <div className="confirm-actions">
                <Button onClick={() => select("")}>取消下月预约</Button>
              </div>
            )}
          </>
        ) : (
          <div className="plan-review">
            {choice && (
              <>
                <strong>{choice.name}</strong>
                <p>{choice.description}</p>
              </>
            )}
            {choice && !current && <p>下个计费周期起生效。</p>}
            {current && (
              <p className="plan-warning">
                {choice
                  ? "将先取消「" + current.name + "」，再预约新套餐。若新预约失败，原预约不会自动恢复。"
                  : "确认取消「" + current.name + "」的预约？本月套餐不变。"}
              </p>
            )}
            <div className="confirm-actions">
              <Button disabled={busy} onClick={() => select(null)}>
                返回
              </Button>
              <Button variant="primary" busy={busy} onClick={() => void submit()}>
                {!choice ? "确认取消" : current ? "取消原预约并更换" : "确认预约"}
              </Button>
            </div>
          </div>
        ))}
    </Dialog>
  );
}
