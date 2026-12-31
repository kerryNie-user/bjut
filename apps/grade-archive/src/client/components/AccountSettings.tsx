import { ChevronDown, UserRound } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { SettingsDto } from "../api";
import { useLearningSettings } from "../hooks/useLearningSettings";
import { CampusAccountSettings } from "./CampusAccountSettings";
import { LearningAccountSettings, LearningDownloadSettings } from "./LearningAccountSettings";
import { Disclosure, DisclosureTitle, IconTile, Panel } from "./ui";

type Props = { settings: SettingsDto | null; reload: () => void; hash: string };

export function AccountSettings({ settings, reload, hash }: Props) {
  const group = useRef<HTMLDetailsElement>(null);
  const learning = useLearningSettings();

  // Direct links from a sign-in error reveal just the relevant settings group.
  useLayoutEffect(() => {
    const row = hash && document.getElementById(hash.slice(1));
    if (!row || !group.current?.contains(row)) return;
    group.current.open = true;
    const frame = requestAnimationFrame(() => row.scrollIntoView?.({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, [hash]);

  return <>
    <Panel as="div">
      <Disclosure ref={group} className="settings-accounts">
        <DisclosureTitle className="settings-heading">
          <IconTile icon={UserRound} />
          账号与密码
          <ChevronDown size={19} aria-hidden="true" />
        </DisclosureTitle>
        <div className="account-rows">
          {(["academic", "my", "network"] as const).map(service =>
            <CampusAccountSettings key={service} service={service} settings={settings} reload={reload} />)}
          <LearningAccountSettings editor={learning} />
        </div>
      </Disclosure>
    </Panel>
    <LearningDownloadSettings editor={learning} />
  </>;
}
