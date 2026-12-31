import { WebVpn } from "../components/WebVpn";
import { Anchor, Button, Disclosure, DisclosureTitle, ControlLabel, ErrorState, Input, SettingsSection, Switch, TimeField } from "../components/ui";
import { useCampusLink } from "../hooks/useCampusLink";
import { ReminderSettings } from "../components/ReminderSettings";
import { HomeLayoutSettings } from "../components/HomeLayoutSettings";
import { GithubFeedback } from "../components/GithubFeedback";
import { SoftwareUpdates } from "../components/SoftwareUpdates";
import { AccountSettings } from "../components/AccountSettings";
import { ArrowUpRight, Globe2, RefreshCw, RotateCw, Clock3 } from "lucide-react";
import { useSettingsEditor } from "../hooks/useSettingsEditor";
import "../settings.css";

export function SettingsPage({ hash = "" }: { hash?: string }) {
  const campusLink = useCampusLink();
  const {
    state, reload, initial, busy, syncTime, baseUrl, weightedOnly, localDomain,
    changeWeightedOnly, synchronizeNow, restartLocalService, changeTime, changeUrl, changeDomain,
  } = useSettingsEditor();

  return <div className="settings-stack">
    {state.status === "error" && <ErrorState>
      {state.error.message}<Button onClick={reload}>重试</Button>
    </ErrorState>}
    <AccountSettings settings={initial} reload={reload} hash={hash} />
    {initial && <SettingsSection title="自动同步" icon={Clock3}>
      <div className="settings-form">
        <ControlLabel className="wide-field"><span>每日同步时间</span><TimeField value={syncTime} onChange={changeTime} /></ControlLabel>
        <Button variant="primary" disabled={!!busy.connect} onClick={synchronizeNow}>
          <RefreshCw size={15} className={busy.connect ? "spin" : ""} />
          {busy.connect ? "正在同步" : "立即同步全部"}
        </Button>
      </div>
      <Switch label="只看计入最终加权" checked={weightedOnly} disabled={!!busy.weightedOnly} onChange={changeWeightedOnly} />
    </SettingsSection>}
    <ReminderSettings />
    <HomeLayoutSettings />
    <SettingsSection title="网站与本地访问" icon={Globe2}>
      <WebVpn />
      <Disclosure className="site-directory">
        <DisclosureTitle>常用网站</DisclosureTitle>
        <div>
          {[
            ["教务管理系统", baseUrl.startsWith("https://") ? baseUrl : "https://jwglxt.bjut.edu.cn/"],
            ["查询空闲教室", "https://jwglxt.bjut.edu.cn/cdjy/cdjy_cxKxcdlb.html?gnmkdm=N2155"],
            ["MY 门户", "https://my.bjut.edu.cn/"], ["校园邮箱", "https://mail.bjut.edu.cn/"],
            ["网络自助", "https://jfself.bjut.edu.cn/"], ["WebVPN", "https://webvpn.bjut.edu.cn/"],
            ["学习通", "https://i.chaoxing.com/"], ["GitHub", "https://github.com/kerryNie-user/bjut"],
          ].map(([name, url]) => <Anchor key={name} target="_blank" href={campusLink(url!)}>{name}<ArrowUpRight size={14} /></Anchor>)}
        </div>
        <div className="settings-form">
          <ControlLabel className="wide-field"><span>教务管理系统地址</span>
            <Input type="url" value={campusLink(baseUrl)} disabled={!initial} readOnly={campusLink(baseUrl) !== baseUrl}
              onChange={event => changeUrl(event.target.value)} required />
          </ControlLabel>
        </div>
      </Disclosure>
      <div className="settings-form">
        <ControlLabel className="wide-field"><span>本地域名</span>
          <Input aria-label="本地域名" type="text" value={localDomain} disabled={!initial || !!busy.localDomain || !!busy.restart}
            onChange={event => changeDomain(event.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} />
        </ControlLabel>
        <Button disabled={!!busy.localDomain || !!busy.restart || !!busy.sync || !localDomain.trim()} onClick={() => void restartLocalService()}>
          <RotateCw className={busy.restart ? "spin" : undefined} size={15} />重启服务
        </Button>
      </div>
    </SettingsSection>
    <SoftwareUpdates />
    <GithubFeedback key={state.status === "success" ? state.data.username : ""} />
  </div>;
}
