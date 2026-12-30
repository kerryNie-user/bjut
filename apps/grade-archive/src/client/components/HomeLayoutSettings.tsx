import { LayoutDashboard } from "lucide-react";
import { homeTitles, setHomeVisibility, useHomeLayout } from "../hooks/useHomeLayout";
import { SettingsSection, Switch, useToast } from "./ui";

export function HomeLayoutSettings() {
  const { notify } = useToast();
  const modules = useHomeLayout();
  return (
    <SettingsSection id="home-layout" title="首页显示" icon={LayoutDashboard}>
      <div className="home-settings">
        {modules.map(({ id, visible }) => (
          <Switch key={id} label={homeTitles[id]} checked={visible}
            onChange={(checked) => {
              setHomeVisibility(id, checked);
              notify({ operation: "home-layout", kind: "success", message: homeTitles[id] + (checked ? "已显示" : "已隐藏") });
            }} />
        ))}
      </div>
    </SettingsSection>
  );
}
