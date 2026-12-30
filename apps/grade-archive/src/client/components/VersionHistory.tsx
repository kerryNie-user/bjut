import { ArrowDownToLine, ArrowRight, RefreshCw, Undo2 } from "lucide-react";
import { useState } from "react";
import notes from "../../domain/release-notes.json";
import type { SoftwareStatus } from "../api";
import { example } from "../runtime";
import { Button, Dialog } from "./ui";
import "./version-history.css";

const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
const releases = Object.entries(notes).sort(([a], [b]) => compare(b, a));

type Props = {
  status: SoftwareStatus;
  busy: boolean;
  error: string;
  close(): void;
  download(version: string): void;
  install(version: string): void;
};

export function VersionHistory({ status, busy, error, close, download, install }: Props) {
  const [target, setTarget] = useState("");
  const { current, rollbackReady, rollbackSize, rollbackTarget, received } = status;
  if (target && rollbackReady === target) {
    return <Dialog key="confirm" title="确认回退版本" close={() => setTarget("")}>
      <div className="rollback-confirm">
        <div className="rollback-route"><span>v{current}</span><ArrowRight size={17} /><strong>v{target}</strong></div>
        <p>安装前会备份本机数据库，并关闭自动安装更新。安装时服务会重启。</p>
        {compare(target, "0.6.1") < 0 && <p>这个版本共用一套教务、MY 和校园网账号。使用不同密码时，部分服务可能无法登录。</p>}
        <div className="rollback-actions">
          <Button onClick={() => setTarget("")}>取消</Button>
          <Button variant="primary" disabled={busy || example} onClick={() => install(target)}>确认回退</Button>
        </div>
      </div>
    </Dialog>;
  }
  return <Dialog key="history" title="更新简介与回退" close={close}>
    <div className="version-list">
      {releases.filter(([v]) => compare(v, current) <= 0).map(([v, summary]) => {
        const active = v === current;
        const ready = v === rollbackReady;
        const working = v === rollbackTarget;
        return <section key={v} className="version-row" aria-label={"v" + v}>
          <header>
            <strong>v{v}</strong>
            {active ? <span>当前版本</span> : !example &&
              <Button disabled={busy} aria-label={(ready ? "回退到 v" : "下载 v") + v}
                onClick={() => ready ? setTarget(v) : download(v)}>
                {working ? <><RefreshCw size={14} className="spin" />
                  {status.phase === "installing" ? "回退中" : rollbackSize ? Math.floor(received * 100 / rollbackSize) + "%" : "核验中"}</>
                  : ready ? <><Undo2 size={14} />回退</> : <><ArrowDownToLine size={14} />下载</>}
              </Button>}
          </header>
          <p>{summary}</p>
        </section>;
      })}
      {error && <p className="version-error" role="alert">{error}</p>}
    </div>
  </Dialog>;
}
