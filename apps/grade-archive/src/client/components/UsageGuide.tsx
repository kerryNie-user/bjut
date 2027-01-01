import { Compass } from "lucide-react";
import { useContext, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { clientStorage, example } from "../runtime";
import { FirstVisit } from "./FirstRun";
import { Action, SpotlightTour, type TourStep } from "./ui";

const seenKey = "bjut:guide-seen";

// Only inert example pages are shown. Never navigate the user's account, mailbox or downloads.
const settingsPage = "/example/settings?preview=guide";
const learning = "/example/learning?preview=guide";
const steps: TourStep[] = [
  { preview: settingsPage, target: ".settings-accounts > summary", title: "设置 · 账号与密码",
    hint: "展开这里，分别设置各服务的账号。" },
  { preview: settingsPage, target: "#account-my .account-form", title: "设置 · MY 门户与邮箱",
    hint: "输入 MY 账号和密码，再点「保存」。" },
  { preview: "/example/network?preview=guide", target: ".vpn-controls .settings-check", title: "网络 · WebVPN",
    hint: "校外打开开关，按提示登录 WebVPN。" },
  { preview: "/example/mail?preview=guide", target: ".mail-view", title: "邮箱 · 切换视图",
    hint: "切到「会话」，按联系人查看往来邮件。" },
  { preview: learning, target: ".learning-pick", title: "学习通资料 · 选择课程",
    hint: "选中常用课程，再点「保存选择」。" },
  { preview: learning, target: ".learning-options .choice-select", title: "学习通资料 · 内容范围",
    hint: "在这里勾选要查询的资料、章节或作业。" },
  { preview: learning, target: ".learning-courses .learning-toolbar .learning-tools", title: "学习通资料 · 查询与下载",
    hint: "先查询文件清单，再按需批量下载。" },
  { preview: learning, target: ".learning-course-name", title: "学习通资料 · 单门课",
    hint: "点课程名展开目录，单独下载需要的文件。" },
  { preview: settingsPage, target: "#feedback .feedback-actions > button:first-child", title: "设置 · 意见反馈",
    hint: "点「我要许愿」反馈问题或提建议。" },
];

export function UsageGuide({ settings }: { settings: boolean }) {
  const firstVisit = useContext(FirstVisit);
  const [params, setParams] = useSearchParams();
  const preview = example && params.get("guide") === "1";
  const [open, setOpen] = useState(() => {
    if (preview) return true;
    if (!firstVisit) return false;
    try { return !clientStorage().getItem(seenKey); } catch { return true; }
  });

  function close() {
    setOpen(false);
    try { clientStorage().setItem(seenKey, "1"); } catch { /* 私密浏览仍可关闭引导。 */ }
    if (preview) {
      const next = new URLSearchParams(params);
      next.delete("guide");
      setParams(next, { replace: true });
    }
  }

  return <>
    {settings && <Action className="replay-guide" aria-haspopup="dialog" onClick={event => {
      // Pointer activation in Safari need not focus a button. Let the dialog restore it on close.
      event.currentTarget.focus({ preventScroll: true });
      setOpen(true);
    }}>
      <Compass size={16} aria-hidden="true" />重看使用引导
    </Action>}
    {open && <SpotlightTour steps={steps} close={close} />}
  </>;
}
