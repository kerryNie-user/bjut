import { BookOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { learningCall } from "../learning-api";
import { LEARNING_REFRESH_EVENT } from "../learning-status";
import { clearPageCache, pageCache } from "../page-cache";
import { AccountForm, SettingsSection } from "./SettingsSection";
import { useToast } from "./ToastProvider";
import { Button } from "./ui/Button";

const account = z.object({ phone: z.string().default(""), root: z.string().default(""), saved: z.boolean().default(false) });
const cache = pageCache("settings", account, "learning");

export function LearningAccountSettings() {
  const { notify } = useToast();
  const [profile, setProfile] = useState(() => cache.read() ?? account.parse({}));
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"account" | "directory" | null>(null);
  const edited = useRef({ phone: false, root: false });

  useEffect(() => {
    let alive = true;
    void learningCall("").then(data => {
      if (!alive) return;
      if (!data.loggedIn && (data.busy || data.loginError) && !data.phone) return;
      const next = account.parse(data);
      cache.write(next);
      setProfile(current => ({
        saved: next.saved,
        phone: edited.current.phone ? current.phone : next.phone,
        root: edited.current.root ? current.root : next.root,
      }));
    }).catch(() => {
      if (alive && !cache.read()) notify({ kind: "error", message: "学习通设置暂时无法读取" });
    });
    return () => { alive = false; };
  }, [notify]);

  function edit(field: "phone" | "root", value: string) {
    edited.current[field] = true;
    setProfile(current => ({ ...current, [field]: value }));
  }

  async function save(target: "account" | "directory") {
    if (busy) return;
    setBusy(target);
    try {
      const previous = cache.read() ?? account.parse({});
      if (target === "account") {
        await learningCall("/login", { phone: profile.phone.trim(), password });
        if (previous.phone !== profile.phone.trim()) clearPageCache("learning");
        cache.write({ ...previous, saved: true, phone: profile.phone.trim() });
        setProfile(current => ({ ...current, saved: true }));
        setPassword(current => current === password ? "" : current);
        notify({ kind: "success", message: "学习通账号已保存" });
      } else {
        await learningCall("/settings", { root: profile.root });
        cache.write({ ...previous, root: profile.root });
        notify({ kind: "success", message: "下载目录已保存" });
      }
      window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT));
    } catch (error) {
      notify({ kind: "error", message: error instanceof Error ? error.message : "保存失败" });
    } finally { setBusy(null); }
  }

  return <SettingsSection id="learning-account" title="学习通账号" icon={BookOpen}
    detail={<span>{profile.saved ? "账号已保存" : "未配置"}</span>}>
    <AccountForm name="学习通手机号" phone username={profile.phone} onUsername={value => edit("phone", value)}
      password={password} onPassword={setPassword} saved={profile.saved} busy={busy === "account"}
      disabled={!!busy} onSubmit={() => void save("account")} />
    <form className="settings-form" onSubmit={event => { event.preventDefault(); void save("directory"); }}>
      <label className="wide-field"><span>资料下载目录</span>
        <input aria-label="资料下载目录" value={profile.root} onChange={event => edit("root", event.target.value)} required />
      </label>
      <Button type="submit" busy={busy === "directory"} disabled={!!busy || !profile.root.trim()}>保存目录</Button>
    </form>
  </SettingsSection>;
}
