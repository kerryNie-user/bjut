import type { NetworkBilling as Billing } from "../../domain/campus";
import { snapshots, getNetworkBilling } from "../api";
import { NetworkTools } from "./NetworkControls";
import { CampusPanel } from "./CampusPanel";
import "../billing.css";

const yuan = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const units = ["KB", "MB", "GB", "TB"];

function trafficValue(raw?: string) {
  const match = /^(\d+(?:\.\d+)?)\s*([KMGT]B)$/i.exec(raw?.trim() ?? "");
  if (!match) return null;
  const unit = match[2]!.toUpperCase();
  return { amount: match[1], unit, size: Number(match[1]) * 1024 ** units.indexOf(unit) };
}

function BillingRing({ data, usage }: { data: Billing; usage?: string | undefined }) {
  const used = trafficValue(data.traffic?.used ?? usage?.match(/已用\s*([\d.]+\s*[KMGT]B)/i)?.[1]);
  const available = trafficValue(data.traffic?.available ?? usage?.match(/可用\s*([\d.]+\s*[KMGT]B)/i)?.[1]);
  const total = used && available ? used.size + available.size : 0;
  const portion = used && total ? used.size / total : 0;

  return <div className="billing-ring">
    <svg viewBox="0 0 240 240" aria-hidden="true">
      <g transform="rotate(135 120 120)" fill="none" strokeWidth="12" strokeLinecap="round">
        <circle cx="120" cy="120" r="110" pathLength="100" strokeDasharray="75 100"
          stroke={total ? "var(--remaining)" : "var(--border)"} />
        {portion > 0 && <circle cx="120" cy="120" r="110" pathLength="100"
          strokeDasharray={portion * 75 + " 100"} stroke="var(--accent)" />}
      </g>
    </svg>
    <dl className="billing-usage">
      <div><dt>已用</dt><dd>{used ? <>{used.amount} <small>{used.unit}</small></> : "—"}</dd></div>
      <div><dt>可用</dt><dd>{available ? <>{available.amount} <small>{available.unit}</small></> : "—"}</dd></div>
    </dl>
    <div className="billing-balance">
      网费余额 {data.balance === null ? "—" : <><strong>{yuan.format(data.balance)}</strong> 元</>}
    </div>
  </div>;
}

function nextMonth(checkedAt: string) {
  // 以查询时的北京时间为准，月末先回到 1 日，避免跳过二月。
  const date = new Date(Date.parse(checkedAt) + 8 * 3600_000);
  date.setUTCMonth(date.getUTCMonth() + 1, 1);
  return date.toISOString().slice(0, 7);
}

function BillingDetail({ data }: { data: Billing }) {
  const current = data.subscriptions?.find(plan => plan.status === "生效中");
  const reserved = data.subscriptions?.find(plan => plan.status === "已预约");
  const month = nextMonth(data.checkedAt);
  const nextPlan = reserved?.period?.startsWith(month) ? reserved.name :
    !data.subscriptions || data.notice || (reserved && !reserved.period) ? "暂未获取" : "未预约";

  return <>
    <BillingRing data={data} usage={current?.usage} />
    <dl className="billing-plans">
      <div><dt>本月</dt><dd>{current?.name ?? (data.subscriptions ? "未订购" : "暂未获取")}</dd></div>
      <div><dt>下月</dt><dd>{nextPlan}</dd></div>
    </dl>
  </>;
}

// MY can report the balance even if the traffic or subscription lookup failed.
function reconcileBilling(previous: Billing, incoming: Billing): Billing {
  const balance = incoming.balance ?? previous.balance;
  // Do not attach an old reservation to a newer balance or carry it into another billing month.
  const subscriptions = incoming.subscriptions ?? (nextMonth(previous.checkedAt) === nextMonth(incoming.checkedAt)
    ? previous.subscriptions?.filter(plan => plan.status !== "已预约") ?? null : null);
  const used = incoming.traffic?.used ?? previous.traffic?.used;
  const available = incoming.traffic?.available ?? previous.traffic?.available;
  if (balance === incoming.balance && subscriptions === incoming.subscriptions &&
      used === incoming.traffic?.used && available === incoming.traffic?.available) return incoming;
  return { ...incoming, balance, subscriptions, traffic: { used, available },
    ...(!incoming.subscriptions && { notice: incoming.notice || "下月预约暂未更新" }) };
}

export function NetworkBilling() {
  return (
    <CampusPanel source="Billing" cache={snapshots.billing} reconcile={reconcileBilling} title="网费与订阅" load={getNetworkBilling} autoRefresh footer={(refresh, busy) => <NetworkTools refresh={refresh} busy={busy} />}
      placeholder={<><BillingRing data={{ checkedAt: "", source: "my", balance: null, subscriptions: null }} />
        <dl className="billing-plans"><div><dt>本月</dt><dd>—</dd></div><div><dt>下月</dt><dd>—</dd></div></dl></>}
      portal={{ href: "https://jfself.bjut.edu.cn/", label: "自助服务" }}>
      {data => <BillingDetail data={data} />}
    </CampusPanel>
  );
}
