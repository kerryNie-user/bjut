import type { ButtonHTMLAttributes } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary";
  busy?: boolean;
};

export function Button({ variant = "secondary", className = "", type = "button", busy, disabled, children, ...props }: Props) {
  return <button type={type} className={`${variant}-button ${className}`} disabled={disabled || busy} aria-busy={busy} {...props}>
    {busy ? "正在处理" : children}
  </button>;
}

export function SelectionButton({ selected, ...props }: Props & { selected: boolean }) {
  return <Button {...props} aria-pressed={selected} />;
}
