import { load, type CheerioAPI } from "cheerio";
import type { NetworkBilling } from "../../../src/domain/campus.js";
import { AuthenticationError, ParserChangedError } from "../../../src/domain/errors.js";

type Subscription = NonNullable<NetworkBilling["subscriptions"]>[number];

function text(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function label(value: string) {
  return value.replace(/[\s:：]/g, "");
}

function checkLogin($: CheerioAPI) {
  if ($("#randomDiv:not(.hide)").length || /\}\)\(['"][^'"\n]*验证码/.test($("script").text())) {
    throw new AuthenticationError("校园网自助服务需要验证码，请前往 JFSELF 完成验证。");
  }
}

function authenticated(html: string) {
  const $ = load(html);
  if ($("form input[name=password]").length) {
    checkLogin($);
    throw new AuthenticationError("校园网自助服务登录未通过，请前往 JFSELF 核对登录状态。");
  }
  return $;
}

export function parseLogin(html: string) {
  const $ = load(html);
  checkLogin($);
  const form = $("form.v-form");
  const path = form.attr("action") ?? "";
  if (form.length !== 1 || form.attr("method")?.toLowerCase() !== "post" ||
      !/^\/Self\/login\/verify(?:;jsessionid=[\w-]+)?$/i.test(path) ||
      !form.find("input[name=account]").length || !form.find("input[name=password]").length ||
      !form.find("input[name=checkcode]").length) {
    throw new ParserChangedError("校园网自助服务登录页已变更。");
  }
  return { path, fields: new URLSearchParams(form.serialize()) };
}

function plan(name: string, explanation: string, status: string): Subscription {
  const description = text(explanation).replace(/[；;]$/, "");
  const price = /每月\s*(\d+(?:\.\d+)?)\s*元/.exec(description)?.[1];
  return {
    name, status,
    price: price ? price + " 元/月" : /每月\s*免费/.test(description) ? "免费" : undefined,
    description: description || undefined,
  };
}

export function parseDashboard(html: string, username: string): Pick<NetworkBilling, "balance" | "subscriptions" | "traffic"> {
  const $ = authenticated(html);
  function field(key: string) {
    return $("label").filter((_, node) => label($(node).text()) === key)
      .first().closest(".row").children().last().children("span").first();
  }
  function metric(key: string) {
    return text($("dl dd").filter((_, node) => label($(node).text()) === key)
      .first().siblings("dt").text());
  }
  if (text(field("账号").text()) !== username) throw new ParserChangedError("网费查询返回的账号与当前账号不符。");
  const money = /^([+-]?\d+(?:\.\d+)?)\s*元$/.exec(metric("账户余额"));
  const balance = money ? Number(money[1]) : null;
  const volume = (key: string) => {
    const match = /^(\d+(?:\.\d+)?)\s*([KMGT]B)$/i.exec(metric(key));
    return match ? match[1] + " " + match[2]!.toUpperCase() : undefined;
  };
  const used = volume("已用流量");
  const available = volume("可用流量");
  const traffic = used || available ? { used, available } : undefined;
  const value = field("套餐");
  const name = text(value.clone().find("small").remove().end().text());
  if (!name || name === "--") return { balance, traffic, subscriptions: null };
  if (/^(?:无|暂无套餐|未订购)$/.test(name)) return { balance, traffic, subscriptions: [] };

  const current = plan(name, value.find("small").text(), "生效中");
  const period = text(field("计费周期").text());
  if (period) current.period = period;
  const usage = [
    used && "已用 " + used,
    available && "可用 " + available,
  ].filter(Boolean).join(" · ");
  if (usage) current.usage = usage;
  return { balance, traffic, subscriptions: [current] };
}

// The package page also advertises every available plan. Only the reservation notice is personal.
export function parseReservation(html: string): Subscription | null {
  const $ = authenticated(html);
  const heading = $(".alert strong").filter((_, node) => label($(node).text()) === "当前已预约套餐").first();
  if (!heading.length && text($("h2").first().text()) === "预约套餐" &&
      $(".pick-card-title").length && !$("body").text().includes("您已预约")) return null;
  const message = text(heading.next().text());
  const match = /^您已预约\s*(\d{4}-\d{2}-\d{2})\s*使用新套餐[：:]\s*(.+)$/.exec(message);
  if (!match?.[1] || !match[2]) throw new ParserChangedError("预约套餐信息暂时无法读取。");
  const [name, description] = match[2].split(/\s+-\s+/, 2);
  if (!name) throw new ParserChangedError("预约套餐名称缺失。");
  return { ...plan(name, description ?? "", "已预约"), period: match[1] + " 起生效" };
}
