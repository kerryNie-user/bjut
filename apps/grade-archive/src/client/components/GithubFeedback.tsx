import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Github, Inbox, MessageCircle, Sparkles, Star, Trash2 } from "lucide-react";
import { getGithubStatus, githubAction, type GithubStatus } from "../api";
import { example } from "../runtime";
import {
  Anchor,
  Button,
  ControlLabel,
  Dialog,
  Disclosure,
  DisclosureTitle,
  Form,
  IconButton,
  Input,
  SettingsSection,
  TextArea,
  useToast,
} from "./ui";
import "./github-feedback.css";

const repo = "https://github.com/kerryNie-user/bjut";
const tokenUrl = "https://github.com/settings/tokens/new?scopes=public_repo&description=BJUT";
type View = "wish" | "queue" | "link" | "linkStar" | "account";
type Action = Parameters<typeof githubAction>[0];

function requestId() {
  // randomUUID is not available at the local HTTP domain in every browser.
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function GithubFeedback() {
  const { begin, notify } = useToast();
  const [state, setState] = useState<GithubStatus>();
  const [view, show] = useState<View | null>(null);
  const [origin, setOrigin] = useState<"wish" | "queue" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useRef("");
  const seq = useRef(0);
  const locked = useRef(false);
  const current = useRef<GithubStatus>(undefined);
  const apply = useCallback((next: GithubStatus) => {
    current.current = next;
    setState(next);
  }, []);

  const load = useCallback(
    async (passive = false) => {
      if (locked.current) return;
      const version = ++seq.current;
      const finish = passive ? null : begin("github-read", "正在读取许愿列表", false);
      try {
        const next = await getGithubStatus();
        if (seq.current !== version) return;
        if (
          passive &&
          current.current?.login === next.login &&
          next.latest &&
          next.latest !== current.current?.latest
        ) {
          notify({ operation: "github-wish", kind: "success", message: "许愿已发布到 GitHub" });
        }
        apply(next);
      } catch {
        finish?.({ kind: "error", message: "暂时无法读取许愿列表" });
      } finally {
        finish?.();
      }
    },
    [apply, begin, notify],
  );

  useEffect(() => {
    void load();
    const refresh = () => {
      if (!document.hidden) void load(true);
    };
    window.addEventListener("focus", refresh);
    return () => {
      ++seq.current;
      window.removeEventListener("focus", refresh);
    };
  }, [load]);
  useEffect(() => {
    if (!state?.pending.some((p) => !p.draft)) return;
    // Read only the local outbox. The service owns the twelve-hour GitHub check.
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [load, state]);

  function link(from: "wish" | "queue" | null, star = false) {
    setOrigin(from);
    show(star ? "linkStar" : "link");
  }
  function close() {
    if (locked.current) return;
    setToken("");
    show(view === "link" ? origin : null);
    setOrigin(null);
  }
  async function act(action: Action, data: object = {}) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    const version = ++seq.current;
    const messages = {
      link: "正在连接 GitHub",
      unlink: "正在断开 GitHub",
      star: "正在点赞",
      wish: state?.login ? "正在发布许愿" : "正在保存草稿",
      retry: "正在发送许愿",
      discard: "正在移除许愿",
    };
    const finish = begin("github-" + action, messages[action]);
    try {
      const next = await githubAction(action, { login: state?.login ?? null, ...data });
      if (seq.current !== version) {
        finish();
        return;
      }
      apply(next);
      if (action === "link") {
        setToken("");
        show(origin);
        setOrigin(null);
        if (view === "linkStar" && !next.starred) {
          const result = await githubAction("star", { login: next.login });
          if (version === seq.current) apply(result);
          finish("已在 GitHub 点赞");
        } else finish(next.starred && view === "linkStar" ? "已在 GitHub 点赞" : "已连接 GitHub");
      } else if (action === "wish" || action === "retry") {
        const key = action === "wish" ? id.current : (data as { id: string }).id;
        const queued = next.pending.find((p) => p.id.replaceAll("-", "") === key.replaceAll("-", ""));
        if (action === "wish") {
          setTitle("");
          setBody("");
          id.current = "";
          show(null);
        }
        if (action === "retry" && !next.pending.length) show(null);
        if (queued?.draft) finish({ kind: "info", message: "已保存，连接 GitHub 后可发送" });
        else if (queued) finish({ kind: "error", message: "已加入待发，12 小时后重试" });
        else finish("许愿已发布到 GitHub");
      } else {
        finish(action === "star" ? "已在 GitHub 点赞" : action === "discard" ? "已从待发中移除" : "已断开 GitHub");
        if (action !== "discard" || !next.pending.length) show(null);
      }
    } catch (e) {
      finish({ kind: "error", message: e instanceof Error ? e.message : "暂时无法连接 GitHub" });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  const lockedOut = example || busy || !state;
  const linking = view === "link" || view === "linkStar";
  const count = state?.pending.length ?? 0;
  const titles = {
    wish: "我要许愿",
    queue: "待发许愿",
    link: "连接 GitHub",
    linkStar: "为作者点赞",
    account: "GitHub 账号",
  };
  return (
    <SettingsSection title="意见反馈" id="feedback" icon={MessageCircle}>
      <div className="feedback-actions">
        <Button variant="primary" onClick={() => show("wish")} disabled={busy}>
          <Sparkles size={16} />
          我要许愿
        </Button>
        {!state?.starred && (
          <Button
            disabled={lockedOut}
            title="在 GitHub 给 kerryNie-user/bjut 加星"
            onClick={() => (state?.login ? void act("star") : link(null, true))}
          >
            <Star size={16} />
            为作者点赞
          </Button>
        )}
        {count > 0 && (
          <Button onClick={() => show("queue")} disabled={busy}>
            <Inbox size={16} />
            待发 {count}
          </Button>
        )}
        {!example && (
          <Button className="feedback-account" disabled={busy} onClick={() => (!state ? void load() : state.login ? show("account") : link(null))}>
            <Github size={15} />
            <span>{!state ? "刷新" : state.login ? "@" + state.login : "连接 GitHub"}</span>
          </Button>
        )}
      </div>
      {view && (
        <Dialog title={titles[view]} close={close}>
          <div className="feedback-body">
            {view === "wish" && (
              <Form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!title.trim() || lockedOut) return;
                  id.current ||= requestId();
                  void act("wish", { id: id.current, title: title.trim(), body: body.trim() });
                }}
              >
                <ControlLabel>
                  <span>希望增加什么功能？</span>
                  <Input
                    value={title}
                    required
                    maxLength={100}
                    disabled={busy || example}
                    onChange={(e) => {
                      id.current = "";
                      setTitle(e.target.value);
                    }}
                  />
                </ControlLabel>
                <ControlLabel>
                  <span>使用场景（可选）</span>
                  <TextArea
                    rows={4}
                    maxLength={4000}
                    value={body}
                    disabled={busy || example}
                    onChange={(e) => {
                      id.current = "";
                      setBody(e.target.value);
                    }}
                  />
                </ControlLabel>
                <p>
                  提交后将在{" "}
                  <Anchor target="_blank" href={repo + "/issues"}>
                    GitHub Issues <ArrowUpRight size={13} />
                  </Anchor>{" "}
                  公开显示，请勿填写个人信息。
                </p>
                <div className="confirm-actions">
                  {!state?.login && (
                    <Button onClick={() => link("wish")} disabled={lockedOut}>
                      <Github size={15} />
                      连接 GitHub
                    </Button>
                  )}
                  <Button type="submit" busy={busy} variant="primary" disabled={lockedOut || !title.trim()}>
                    {state?.login ? "公开提交" : "保存待发"}
                  </Button>
                </div>
              </Form>
            )}
            {view === "queue" && (
              <>
                {state?.pending.map((item) => (
                  <div key={item.id} className="feedback-entry">
                    <div>
                      <strong>{item.title}</strong>
                      {item.body && <p>{item.body}</p>}
                    </div>
                    <div className="confirm-actions">
                      <span>
                        {item.draft
                          ? "仅保存在本机"
                          : "下次重试 " +
                            new Date(item.retryAt * 1000).toLocaleString("zh-CN", {
                              month: "numeric",
                              day: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                      </span>
                      <IconButton
                        disabled={busy}
                        aria-label={"移除待发 " + item.title}
                        onClick={() => void act("discard", { id: item.id })}
                      >
                        <Trash2 size={15} />
                      </IconButton>
                      <Button
                        disabled={busy}
                        onClick={() => (state.login ? void act("retry", { id: item.id }) : link("queue"))}
                      >
                        {!state.login ? "连接 GitHub" : item.draft ? "公开提交" : "立即重试"}
                      </Button>
                    </div>
                  </div>
                ))}
              </>
            )}
            {linking && (
              <>
                <p>
                  {view === "linkStar" ? "连接后将在 GitHub 为 " : "许愿将提交到 "}
                  <Anchor href={repo} target="_blank">
                    kerryNie-user/bjut
                  </Anchor>
                  {view === "linkStar" ? " 点亮 Star。" : "。"}
                </p>
                {state?.cli && (
                  <Button variant="primary" disabled={lockedOut} onClick={() => void act("link", { method: "cli" })}>
                    <Github size={16} />
                    {view === "linkStar" ? "使用本机 GitHub 连接并点赞" : "使用本机 GitHub 连接"}
                  </Button>
                )}
                <Disclosure open={!state?.cli}>
                  <DisclosureTitle>使用个人访问令牌</DisclosureTitle>
                  <Form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (token.trim() && !lockedOut) void act("link", { method: "token", token: token.trim() });
                    }}
                  >
                    <Anchor target="_blank" href={tokenUrl}>
                      前往 GitHub 创建令牌 <ArrowUpRight size={13} />
                    </Anchor>
                    <ControlLabel>
                      <span>GitHub 令牌</span>
                      <Input
                        type="password"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        disabled={busy}
                        autoComplete="off"
                        maxLength={255}
                        spellCheck={false}
                        required
                      />
                    </ControlLabel>
                    <Button type="submit" disabled={lockedOut || !token.trim()}>
                      {view === "linkStar" ? "连接并点赞" : "连接 GitHub"}
                    </Button>
                  </Form>
                </Disclosure>
              </>
            )}
            {view === "account" && (
              <>
                <strong>@{state?.login}</strong>
                <Anchor target="_blank" href={repo + "/issues"}>
                  查看 GitHub Issues <ArrowUpRight size={13} />
                </Anchor>
                <Button disabled={busy} onClick={() => void act("unlink")}>
                  断开连接
                </Button>
              </>
            )}
          </div>
        </Dialog>
      )}
    </SettingsSection>
  );
}
