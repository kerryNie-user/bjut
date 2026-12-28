import { LayoutDashboard, RotateCcw } from "lucide-react";
import { defaultHome, homeTitles, setHomeLayout, useHomeLayout } from "../hooks/useHomeLayout";
import { Button, ReorderList, SettingsSection, Switch } from "./ui";

export function HomeLayoutSettings() {
  const layout = useHomeLayout();
  return (
    <SettingsSection
      id="home-layout"
      title="首页布局"
      icon={LayoutDashboard}
      detail={<span>拖动调整顺序</span>}
    >
      <div className="home-settings">
        <ReorderList
          aria-label="首页模块顺序"
          items={layout}
          label={({ id }) => homeTitles[id]}
          onChange={setHomeLayout}
        >
          {({ id, visible }) => (
            <Switch
              label={homeTitles[id]}
              checked={visible}
              onChange={(checked) =>
                setHomeLayout(layout.map((row) => (row.id === id ? { id, visible: checked } : row)))
              }
            />
          )}
        </ReorderList>
        <Button
          disabled={layout.every((row, i) => row.visible && row.id === defaultHome[i]!.id)}
          onClick={() => setHomeLayout(defaultHome)}
        >
          <RotateCcw size={15} />
          恢复默认布局
        </Button>
      </div>
    </SettingsSection>
  );
}
