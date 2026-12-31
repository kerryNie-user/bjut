import { GraduationCap, Mail, Wifi } from "lucide-react";
import { useRef, useState } from "react";
import { ApiError, type CampusService, type SettingsDto, changeCampusLogin, saveCredentials } from "../api";
import { example } from "../runtime";
import { AccountForm } from "./AccountForm";
import { Button, Dialog, SettingsSection, useToast } from "./ui";

const services = {
  academic: { title: "教务管理系统", icon: GraduationCap },
  my: { title: "MY 门户", icon: Mail },
  network: { title: "校园网", icon: Wifi },
};
type Props = {
  service: "academic" | CampusService;
  settings: SettingsDto | null;
  reload: () => void;
};
type Confirmation = { mode: "copy" | "remove"; username: string };

export function CampusAccountSettings({ service, settings, reload }: Props) {
  const { title, icon } = services[service];
  const target = service === "my" ? " MY 门户" : title;
  const account = service === "academic" ? settings : settings?.accounts?.[service];
  const selected = account?.username ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const pending = useRef(false);
  const { begin } = useToast();
  const username = draft ?? selected;

  async function submit(operation?: Confirmation) {
    if (pending.current || !settings || example) return;
    pending.current = true;
    setBusy(true);
    setConfirm(null);
    const finish = begin("credentials-" + service, operation?.mode === "remove" ? "正在移除账号" : "正在保存账号");
    const reset = () => {
      setPassword("");
      setDraft(null);
      reload();
    };
    try {
      if (service === "academic") {
        await saveCredentials(username.trim(), password);
      } else {
        const change = operation?.mode === "remove" ? { remove: operation.username }
          : operation?.mode === "copy" ? { copyAcademic: operation.username } : { username: username.trim(), password };
        await changeCampusLogin(service, change);
      }
      reset();
      finish(title + (operation?.mode === "remove" ? "账号已移除" : "账号已保存"));
    } catch (error) {
      if (error instanceof ApiError && error.code === "PREVIOUS_CREDENTIAL_RETAINED") reset();
      finish({ kind: "error", message: error instanceof Error ? error.message : "保存失败，请重试" });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  // Secondary actions need an explicit confirmation, even when the username is the same.
  const action = service === "academic" || example || !settings || busy || password || username !== selected ? undefined
    : selected ? {
      label: service === "my" ? "移除 MY 账号" : "移除校园网账号",
      open: () => setConfirm({ mode: "remove", username: selected }),
    } : settings.hasPassword ? {
      label: "复制教务账号到" + target,
      open: () => setConfirm({ mode: "copy", username: settings.username }),
    } : undefined;

  return <SettingsSection id={"account-" + service} title={title} icon={icon} iconAction={action}>
    <AccountForm service={service} username={username} onUsername={setDraft}
      password={password} onPassword={value => { setPassword(value); if (value && draft === null) setDraft(username); }}
      saved={!!account?.hasPassword && username.trim() === selected}
      busy={busy} disabled={!settings} onSubmit={() => void submit()} />
    {confirm && <Dialog title={confirm.mode === "copy" ? "复制到" + target : "移除" + target + "账号"}
      close={() => setConfirm(null)}>
      <p className="account-confirm">{confirm.mode === "copy"
        ? "将教务管理系统的账号 " + confirm.username + " 和密码复制到" + target + "？以后两处可以分别修改。"
        : "从本机移除" + target + "账号 " + confirm.username + " 和密码？其他账号不受影响。"}</p>
      <div className="account-actions">
        <Button onClick={() => setConfirm(null)}>取消</Button>
        <Button variant="primary" onClick={() => void submit(confirm)}>
          {confirm.mode === "copy" ? "确认复制" : "确认移除"}
        </Button>
      </div>
    </Dialog>}
  </SettingsSection>;
}
