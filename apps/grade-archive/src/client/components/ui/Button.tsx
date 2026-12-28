import type { ComponentPropsWithRef } from "react";

type NativeButton = ComponentPropsWithRef<"button">;

// Bare actions retain the surrounding widget's styling. Only explicit submit buttons submit a form.
export function Action({ type = "button", ...props }: NativeButton) {
  return <button type={type} {...props} />;
}

type Props = NativeButton & {
  variant?: "primary" | "secondary";
  busy?: boolean;
};

export function Button({ variant = "secondary", className = "", busy, disabled, children, ...props }: Props) {
  return (
    <Action
      className={`${variant}-button ${className}`.trim()}
      disabled={disabled || busy}
      aria-busy={busy}
      {...props}
    >
      {busy ? "正在处理" : children}
    </Action>
  );
}

export function IconButton({ className = "", ...props }: NativeButton & { "aria-label": string }) {
  return <Action className={`icon-button ${className}`.trim()} {...props} />;
}
