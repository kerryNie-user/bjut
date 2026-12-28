import { Checkbox, ControlLabel } from "./Controls";
import "./switch.css";

type Props = { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void };
export function Switch({ label, checked, disabled, onChange }: Props) {
  return (
    <ControlLabel className="settings-check">
      <Checkbox checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </ControlLabel>
  );
}
