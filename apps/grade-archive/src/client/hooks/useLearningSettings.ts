import { useEffect, useRef, useState } from "react";
import { learningCall, learningProfile as account, learningSettings as cache } from "../learning-api";
import { LEARNING_REFRESH_EVENT } from "../learning-status";
import { clearPageCache } from "../page-cache";
import { useToast } from "../components/ui";
import { useOptionalLearningStatus } from "./useLearningStatus";

export function useLearningSettings() {
  const { begin, notify } = useToast();
  const session = useOptionalLearningStatus();
  const [profile, setProfile] = useState(() => account.parse(cache.read() ?? {}));
  const savedPhone = useRef("");
  const version = useRef(0);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"account" | "directory" | null>(null);
  const edited = useRef({ phone: false, root: false });

  useEffect(() => {
    const currentVersion = version.current;
    let alive = true;
    void learningCall("").then(data => {
      if (!alive || currentVersion !== version.current) return;
      if (!data.loggedIn && (data.busy || data.loginError) && !data.phone) return;
      const next = account.parse(data);
      savedPhone.current = next.phone;
      cache.write(next);
      setProfile(current => ({
        saved: next.saved,
        phone: edited.current.phone ? current.phone : next.phone,
        root: edited.current.root ? current.root : next.root,
      }));
    }).catch(() => {
      if (alive && currentVersion === version.current) notify({ kind: "error", message: "学习通设置暂时无法读取" });
    });
    return () => { alive = false; };
  }, [notify, session?.status?.libraryId]);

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
        ++version.current;
        if (savedPhone.current !== profile.phone.trim()) clearPageCache("learning");
        savedPhone.current = profile.phone.trim();
        cache.write({ root: previous.root, saved: true });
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

  return {
    profile, busy, edit, save, password,
    saved: profile.saved && profile.phone.trim() === savedPhone.current,
    changePassword(value: string) { edited.current.phone = true; setPassword(value); },
  };
}
