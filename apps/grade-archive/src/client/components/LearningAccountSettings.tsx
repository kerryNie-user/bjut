import { Button, ControlLabel, Form, Input, Select, SettingsSection, useToast } from "./ui";
import { BookOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { learningCall, learningProfile as account, learningSettings as cache } from "../learning-api";
import { LEARNING_REFRESH_EVENT } from "../learning-status";
import { clearPageCache } from "../page-cache";
import { AccountForm } from "./AccountForm";
import { useOptionalLearningStatus } from "../hooks/useLearningStatus";

function LearningConcurrency({ busy }: { busy: boolean }) {
  const session = useOptionalLearningStatus();
  const status = session?.status;
  const count = status?.selectedCourseIds.length ?? 0;
  const limit = status?.preferences?.concurrency ?? "auto";
  const fixed = (n: number) => ({ value: String(n), label: "最多 " + n + " 门" });
  const options = [
    { value: "auto", label: count ? "跟随选课数（" + count + " 门）" : "跟随选课数" },
    ...Array.from({ length: count }, (_, i) => fixed(i + 1)),
  ];
  if (typeof limit === "number" && limit > count) options.push(fixed(limit));
  return <div className="settings-query">
    <span>并发查询数量</span>
    <Select aria-label="并发查询数量" value={String(limit)} options={options}
      disabled={busy || !session || session.disabled || !status?.libraryId}
      onChange={value => void session?.submit("/preferences", { concurrency: value === "auto" ? value : Number(value) })} />
  </div>;
}

export function LearningAccountSettings() {
  const { begin } = useToast();
  const session = useOptionalLearningStatus();
  const warning = session?.status?.vaultWarning || session?.status?.loginError;
  const [profile, setProfile] = useState(() => account.parse(cache.read() ?? {}));
  const savedPhone = useRef("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"account" | "directory" | null>(null);
  const edited = useRef({ phone: false, root: false });

  useEffect(() => {
    let alive = true;
    const finish = begin("learning-settings", "正在读取学习通设置", false);
    void learningCall("").then(data => {
      if (!alive) return;
      if (!data.loggedIn && (data.busy || data.loginError) && !data.phone) { finish(data.loginError ? { kind: "error", message: "学习通登录未完成" } : undefined); return; }
      const next = account.parse(data);
      savedPhone.current = next.phone;
      cache.write(next);
      finish();
      setProfile(current => ({
        saved: next.saved,
        phone: edited.current.phone ? current.phone : next.phone,
        root: edited.current.root ? current.root : next.root,
      }));
    }).catch(() => {
      if (alive) finish({ kind: "error", message: "学习通设置暂时无法读取" });
    });
    return () => { alive = false; finish(); };
  }, [begin, session?.status?.libraryId]);

  function edit(field: "phone" | "root", value: string) {
    edited.current[field] = true;
    setProfile(current => ({ ...current, [field]: value }));
  }

  async function save(target: "account" | "directory") {
    if (busy) return;
    setBusy(target);
    const finish = begin("learning-save", target === "account" ? "正在连接学习通" : "正在保存下载目录");
    try {
      const previous = cache.read() ?? account.parse({});
      if (target === "account") {
        await learningCall("/login", { phone: profile.phone.trim(), password });
        if (savedPhone.current !== profile.phone.trim()) clearPageCache("learning");
        savedPhone.current = profile.phone.trim();
        cache.write({root: previous.root, saved: true});
        setProfile(current => ({ ...current, saved: true }));
        setPassword(current => current === password ? "" : current);
        finish({ kind: "success", message: "学习通账号已保存" });
      } else {
        await learningCall("/settings", { root: profile.root });
        cache.write({ ...previous, root: profile.root });
        finish({ kind: "success", message: "下载目录已保存" });
      }
      window.dispatchEvent(new Event(LEARNING_REFRESH_EVENT));
    } catch (error) {
      finish({ kind: "error", message: error instanceof Error ? error.message : "保存失败" });
    } finally { setBusy(null); }
  }

  return <SettingsSection id="learning-account" title="学习通账号" icon={BookOpen}
    detail={<span>{profile.saved ? "账号已保存" : "未配置"}</span>}>
    {warning && <div className="settings-vault-warning" role="status">
      <span>{warning}</span><Button disabled={session?.pending || (!!session?.status?.busy && !session.pollError)} onClick={() => void session?.control("restore")}>重试</Button>
    </div>}
    <AccountForm name="学习通手机号" phone username={profile.phone} onUsername={value => edit("phone", value)}
      password={password} onPassword={setPassword} saved={profile.saved} busy={busy === "account"}
      disabled={!!busy} onSubmit={() => void save("account")} />
    <Form className="settings-form" onSubmit={event => { event.preventDefault(); void save("directory"); }}>
      <LearningConcurrency busy={!!busy} />
      <ControlLabel><span>资料下载目录</span>
        <Input aria-label="资料下载目录" value={profile.root} onChange={event => edit("root", event.target.value)} required />
      </ControlLabel>
      <Button type="submit" busy={busy === "directory"} disabled={!!busy || !profile.root.trim()}>保存目录</Button>
    </Form>
  </SettingsSection>;
}
