import { Action, Button, ControlLabel, Form, Input } from "./ui";
import { example } from "../runtime";
import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";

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
  service?: "my" | "network";
  submitLabel?: string;
}

export function AccountForm({
  name,
  username,
  onUsername,
  password,
  onPassword,
  saved,
  busy,
  disabled,
  onSubmit,
  phone,
  service,
  submitLabel,
}: AccountFormProps) {
  const [visible, setVisible] = useState(false);
  useEffect(() => { if (!password) setVisible(false); }, [password]);
  if (example) return <p className="muted">退出示例后可设置{name}。</p>;
  const passwordLabel = phone ? "学习通密码" : service === "my" ? "MY 密码" : service === "network" ? "校园网密码" : "教务密码";
  const section = "section-" + (phone ? "learning" : service ?? "academic");
  return (
    <Form
      noValidate
      className="settings-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || disabled || !username.trim() || !password) return;
        setVisible(false);
        onSubmit();
      }}
    >
      <ControlLabel>
        <span>{name}</span>
        <Input
          aria-label={name}
          autoComplete={section + " username"}
          inputMode={phone ? "tel" : "text"}
          value={username}
          readOnly={busy}
          onChange={(event) => onUsername(event.target.value)}
          required
        />
      </ControlLabel>
      <ControlLabel>
        <span>{passwordLabel}</span>
        <span className="password-input">
          <Input
            aria-label={passwordLabel}
            autoComplete={section + " current-password"}
            type={visible ? "text" : "password"}
            placeholder={saved ? "输入新密码以更新" : "输入密码"}
            value={password}
            readOnly={busy}
            onChange={(event) => onPassword(event.target.value)}
            required
          />
          <Action
            className="password-toggle"
            aria-pressed={visible}
            onClick={() => setVisible(!visible)}
            aria-label={(visible ? "隐藏" : "显示") + (phone || service ? passwordLabel : "密码")}
          >
            {visible ? <Eye size={17} /> : <EyeOff size={17} />}
          </Action>
        </span>
      </ControlLabel>
      <Button type="submit" variant="primary" busy={busy} disabled={disabled || !username.trim() || !password}>
        {submitLabel ?? (phone ? "保存学习通账号" : "保存凭据")}
      </Button>
    </Form>
  );
}
