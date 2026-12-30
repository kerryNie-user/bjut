import { Copy, Mail, Trash2, Wifi } from "lucide-react";
import { useRef, useState } from "react";
import { ApiError, type CampusService, type SettingsDto, changeCampusLogin } from "../api";
import { example } from "../runtime";
import { AccountForm } from "./AccountForm";
import { Action, Button, Dialog, SettingsSection, useToast } from "./ui";

type Props = {
  service: CampusService;
  settings: SettingsDto | null;
  reload: () => void;
};
const labels = {
  my: { title: "MY 门户", prefix: "MY ", icon: Mail },
  network: { title: "校园网", prefix: "校园网", icon: Wifi },
};

export function CampusAccountSettings({ service, settings, reload }: Props) {
  const { title, prefix, icon } = labels[service];
  const actionPrefix = service === "my" ? " MY " : "校园网";
  const destination = service === "my" ? " MY 门户" : title;
  const account = settings?.accounts?.[service];
  const selected = account?.username ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ mode: "copy" | "remove"; username: string } | null>(null);
  const pending = useRef(false);
  const { begin } = useToast();
  const username = draft ?? selected;

  async function submit(mode: "save" | "copy" | "remove") {
    if (pending.current || !settings || example || (mode !== "save" && mode !== confirm?.mode)) return;
    pending.current = true;
    setBusy(true);
    setConfirm(null);
    const finish = begin("credentials-" + service, mode === "remove" ? "正在移除账号" : "正在保存账号");
    try {
      await changeCampusLogin(service, mode === "remove" ? { remove: confirm!.username } :
        mode === "copy" ? { copyAcademic: confirm!.username } : { username: username.trim(), password });
      setPassword("");
      setDraft(null);
      reload();
      finish(prefix + (mode === "remove" ? "账号已移除" : "账号已保存"));
    } catch (error) {
      if (error instanceof ApiError && error.code === "PREVIOUS_CREDENTIAL_RETAINED") {
        setPassword("");
        setDraft(null);
        reload();
      }
      finish({ kind: "error", message: error instanceof Error ? error.message : "操作失败，请重试" });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <SettingsSection id={"account-" + service} title={title} icon={icon} detail={!example && <>
    <span>{account?.migrationPending ? "密码待迁移" : account?.unavailable ? "无法读取密码" : account?.hasPassword ? "密码已配置" : "尚未配置密码"}</span>
    {selected ? <Action className="account-option" disabled={busy}
      aria-label={"移除" + actionPrefix + "账号"} onClick={() => setConfirm({ mode: "remove", username: selected })}>
      <Trash2 size={13} />移除账号
    </Action> : settings?.hasPassword && !username && !password &&
      <Action className="account-option" disabled={busy} onClick={() => setConfirm({ mode: "copy", username: settings.username })}>
        <Copy size={13} />复制教务凭据
      </Action>}
  </>}>
    <AccountForm name={prefix + "账号"} service={service} username={username} onUsername={setDraft}
      password={password} onPassword={value => { setPassword(value); if (value && !draft) setDraft(username); }} saved={!!account?.hasPassword && username.trim() === selected}
      submitLabel={"保存" + actionPrefix + "账号"} busy={busy} onSubmit={() => void submit("save")} />
    {confirm && <Dialog title={confirm.mode === "copy" ? "复制到" + destination : "移除" + actionPrefix + "账号"}
      close={() => setConfirm(null)}>
      <p className="account-confirm">{confirm.mode === "copy"
        ? "将本机保存的教务账号 " + confirm.username + " 和密码复制到" + destination + "。以后两处可分别修改。"
        : "从本机移除" + actionPrefix + "账号 " + confirm.username + " 和密码？其他账号不受影响。"}</p>
      <div className="account-actions">
        <Button onClick={() => setConfirm(null)}>取消</Button>
        <Button variant="primary" onClick={() => void submit(confirm.mode)}>
          {confirm.mode === "copy" ? "确认复制" : "确认移除"}
        </Button>
      </div>
    </Dialog>}
  </SettingsSection>;
}
