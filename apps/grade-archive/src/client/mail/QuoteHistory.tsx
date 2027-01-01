import { memo, useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { ReplyQuote } from "../../domain/campus";
import { Action, Switch } from "../components/ui";
import "./quotes.css";

// Same order as the SDK's inline email styles. Only local constants become styles.
const colors = ["#5046cf", "#007e96", "#16803c", "#9144ac", "#a44e12"];

export const QuoteHistory = memo(function QuoteHistory({ history }: { history: ReplyQuote[] }) {
  return <div className="mail-quote-tree">
    {history.reduceRight<ReactNode>((child, entry, level) =>
      <blockquote key={level} style={{ color: colors[level % colors.length] }}
        className={level < 6 ? undefined : "quote-compact"}>
        <div className="mail-quote-author" dir="auto">{entry.attribution}</div>
        <div className="mail-quote-text" dir="auto">{entry.text}</div>
        {child}
      </blockquote>, null)}
  </div>;
});

type Props = {
  history: ReplyQuote[];
  included: boolean;
  disabled: boolean;
  onChange: (include: boolean) => void;
};

export function ReplyHistory({ history, included, disabled, onChange }: Props) {
  const id = useId();
  const [expanded, setExpanded] = useState(true);
  return <section className="reply-history" aria-label="历史引用">
    <div className="reply-history-tools">
      <Action className="reply-history-toggle" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
        历史引用
        <ChevronDown size={15} aria-hidden="true" />
      </Action>
      <Switch label="随信发送" checked={included} disabled={disabled} onChange={onChange} />
    </div>
    {!included && <div className="reply-history-note" role="status">本次不发送历史引用</div>}
    <div id={id} hidden={!expanded}><QuoteHistory history={history} /></div>
  </section>;
}
