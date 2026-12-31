import { Button, ControlLabel, Form, Input, Select, SettingsSection } from "./ui";
import { BookOpen, FolderDown } from "lucide-react";
import type { useLearningSettings } from "../hooks/useLearningSettings";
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

type Editor = { editor: ReturnType<typeof useLearningSettings> };

export function LearningAccountSettings({ editor }: Editor) {
  const { profile, edit, password, changePassword, saved, busy, save } = editor;
  return <SettingsSection id="learning-account" title="学习通" icon={BookOpen}>
    <AccountForm service="learning" username={profile.phone} onUsername={value => edit("phone", value)}
      password={password} onPassword={changePassword} saved={saved}
      busy={busy === "account"} disabled={!!busy} onSubmit={() => void save("account")} />
  </SettingsSection>;
}

export function LearningDownloadSettings({ editor }: Editor) {
  const { profile, edit, busy, save } = editor;
  const session = useOptionalLearningStatus();
  const warning = session?.status?.vaultWarning || session?.status?.loginError;
  return <SettingsSection id="learning-downloads" title="资料下载" icon={FolderDown}>
    {warning && <div className="settings-vault-warning" role="status">
      <span>{warning}</span><Button disabled={session?.pending || (!!session?.status?.busy && !session.pollError)} onClick={() => void session?.control("restore")}>重试</Button>
    </div>}
    <Form className="settings-form" onSubmit={event => { event.preventDefault(); void save("directory"); }}>
      <LearningConcurrency busy={!!busy} />
      <ControlLabel><span>资料下载目录</span>
        <Input aria-label="资料下载目录" value={profile.root} onChange={event => edit("root", event.target.value)} required />
      </ControlLabel>
      <Button type="submit" busy={busy === "directory"} disabled={!!busy || !profile.root.trim()}>保存目录</Button>
    </Form>
  </SettingsSection>;
}
