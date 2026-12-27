import { IconTile } from "./ui/IconTile";
import { Eye, EyeOff, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "./ui/Button";

type SectionProps = { id?: string; title: string; icon: LucideIcon; detail?: ReactNode; children: ReactNode };

export function SettingsSection({ id, title, icon: Icon, detail, children }: SectionProps) {
  return <section id={id} className="panel settings-section" aria-label={title}>
    <div className="settings-heading">
      <IconTile icon={Icon} />
      <div><h3>{title}</h3>{detail}</div>
    </div>
    <div className="settings-fields">{children}</div>
  </section>;
}

interface AccountFormProps {
  name: string;
  username: string;
  onUsername: (value: string) => void;
  password: string;
  onPassword: (value: string) => void;
  saved: boolean;
  busy: boolean;
  disabled?: boolean;
  onSubmit: () => void;
  phone?: boolean;
  submitLabel?: string;
}

export function AccountForm({ name, username, onUsername, password, onPassword, saved,
  busy, disabled, onSubmit, phone, submitLabel }: AccountFormProps) {
  const [visible, setVisible] = useState(false);
  const passwordLabel = phone ? "学习通密码" : "教务密码";
  return <form noValidate className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (busy || disabled || !username.trim() || !password) return;
    setVisible(false);
    onSubmit();
  }}>
    <label><span>{name}</span>
      <input aria-label={name} autoComplete="username" inputMode={phone ? "tel" : "text"}
        value={username} readOnly={busy} onChange={event => onUsername(event.target.value)} required />
    </label>
    <label><span>{passwordLabel}</span>
      <span className="password-input">
        <input aria-label={passwordLabel} autoComplete="current-password" type={visible ? "text" : "password"}
          placeholder={saved ? "输入新密码以更新" : "输入密码"} value={password}
          readOnly={busy} onChange={event => onPassword(event.target.value)} required />
        <button type="button" className="password-toggle" aria-pressed={visible} onClick={() => setVisible(!visible)}
          aria-label={(visible ? "隐藏" : "显示") + (phone ? "学习通密码" : "密码")}>
          {visible ? <Eye size={17} /> : <EyeOff size={17} />}
        </button>
      </span>
    </label>
    <Button type="submit" variant="primary" busy={busy} disabled={disabled || !username.trim() || !password}>
      {submitLabel ?? (phone ? "保存学习通账号" : "保存凭据")}
    </Button>
  </form>;
}
