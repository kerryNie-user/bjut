import type { ComponentPropsWithRef } from "react";

// Use the matching field for dates, time, checkboxes and lists so they render consistently in Safari.
type InputProps = Omit<ComponentPropsWithRef<"input">, "type" | "list">;
export function Input(
  props: InputProps & { type?: "text" | "search" | "url" | "password" | "number" | "email" | "tel" },
) {
  return <input {...props} />;
}
export function TextArea(props: ComponentPropsWithRef<"textarea">) {
  return <textarea {...props} />;
}
export function FileInput(props: InputProps) {
  return <input {...props} type="file" />;
}
export function Checkbox(props: InputProps) {
  return <input {...props} type="checkbox" />;
}
export function ControlLabel(props: ComponentPropsWithRef<"label">) {
  return <label {...props} />;
}
type SegmentProps = ComponentPropsWithRef<"div"> & {
  "aria-label": string;
  role?: "group" | "tablist";
};
export function SegmentedControl({ className = "", role = "group", ...props }: SegmentProps) {
  return <div className={`segmented ${className}`.trim()} role={role} {...props} />;
}
export function Form(props: ComponentPropsWithRef<"form">) {
  return <form {...props} />;
}
export function DataTable(props: ComponentPropsWithRef<"table">) {
  return <table {...props} />;
}
export function Disclosure(props: ComponentPropsWithRef<"details">) {
  return <details {...props} />;
}
export function DisclosureTitle(props: ComponentPropsWithRef<"summary">) {
  return <summary {...props} />;
}
export function ProgressMeter(props: ComponentPropsWithRef<"progress"> & { "aria-label": string }) {
  return <progress {...props} />;
}
export function Anchor({ target, rel, ...props }: ComponentPropsWithRef<"a">) {
  return <a target={target} rel={target === "_blank" ? (rel ?? "noopener noreferrer") : rel} {...props} />;
}
