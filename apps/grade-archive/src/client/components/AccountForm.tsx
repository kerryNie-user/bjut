import { Action, Button, ControlLabel, Form, Input } from "./ui";
import { example } from "../runtime";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface AccountFormProps {
  service: "academic" | "my" | "network" | "learning";
  username: string;
  onUsername: (value: string) => void;
  password: string;
  onPassword: (value: string) => void;
  saved: boolean;
  busy: boolean;
  disabled?: boolean;
  onSubmit: () => void;
  submitLabel?: string;
}

// The visible labels are identical. The accessible names and autofill groups
// keep the four logins distinct for screen readers and password managers.
const labels = {
  academic: ["教务账号", "教务密码", "保存教务账号"],
  my: ["MY 账号", "MY 密码", "保存 MY 账号"],
  network: ["校园网账号", "校园网密码", "保存校园网账号"],
  learning: ["学习通手机号", "学习通密码", "保存学习通账号"],
} as const;

export function AccountForm({
  service, username, onUsername, password, onPassword, saved, busy, disabled, onSubmit, submitLabel,
}: AccountFormProps) {
  const [visible, setVisible] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!password) setVisible(false);
  }, [password]);
  useEffect(() => {
    if (!visible) return;
    const group = form.current?.closest("details");
    const hide = () => setVisible(false);
    group?.addEventListener("toggle", hide);
    return () => group?.removeEventListener("toggle", hide);
  }, [visible]);
  const [userLabel, passwordLabel, saveLabel] = labels[service];
  const section = "section-" + service;
  const readOnly = busy || example;
  const canSave = !readOnly && !disabled && !!username.trim() && !!password;
  return (
    <Form ref={form} noValidate className="settings-form account-form" onSubmit={event => {
      event.preventDefault();
      if (!canSave) return;
      setVisible(false);
      onSubmit();
    }}>
      <ControlLabel>
        <span>用户名</span>
        <Input aria-label={userLabel} autoComplete={example ? "off" : section + " username"}
          inputMode={service === "learning" ? "tel" : "text"} autoCapitalize="none" spellCheck={false}
          value={username} readOnly={readOnly} onChange={event => onUsername(event.target.value)} required />
      </ControlLabel>
      <ControlLabel>
        <span>密码</span>
        <span className="password-input">
          <Input aria-label={passwordLabel} autoComplete={example ? "off" : section + " current-password"}
            type={visible ? "text" : "password"} placeholder={saved ? "••••••••" : ""}
            value={password} readOnly={readOnly} onChange={event => onPassword(event.target.value)} required />
          {password && <Action className="password-toggle" aria-pressed={visible}
            onClick={() => setVisible(value => !value)}
            aria-label={(visible ? "隐藏" : "显示") + (service === "academic" ? "密码" : passwordLabel)}>
            {visible ? <Eye size={17} /> : <EyeOff size={17} />}
          </Action>}
        </span>
      </ControlLabel>
      <Button type="submit" variant="primary" aria-label={submitLabel ?? saveLabel} aria-busy={busy} disabled={!canSave}>
        {submitLabel ?? "保存"}
      </Button>
    </Form>
  );
}
