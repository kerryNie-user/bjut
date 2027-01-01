//! Terminal output is separate from the machine-readable JSON contract.
use super::{Command, Mail, Network, Value};

pub(super) fn clean(text: &str) -> String {
    text.chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch,'\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') {
                ' '
            } else {
                ch
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
fn field(value: &Value) -> String {
    match value {
        Value::String(s) if !s.trim().is_empty() => clean(s),
        Value::Number(n) => n.to_string(),
        _ => "—".to_string(),
    }
}
fn rows(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}
fn label(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

fn folder(lines: &mut Vec<String>, page: &Value, name: &str) {
    lines.push(format!(
        "{name}共 {} 封，本页 {} 封",
        field(&page["total"]),
        rows(&page["messages"]).len()
    ));
    for message in rows(&page["messages"]) {
        let state = if message["unread"] == true {
            "未读"
        } else {
            "已读"
        };
        lines.push(format!(
            "{state}  {}  {}  {}",
            field(&message["receivedAt"]),
            field(&message["from"]),
            field(&message["subject"])
        ));
    }
}

pub fn report(command: &Command, data: &Value) -> String {
    let mut lines = Vec::new();
    match command {
        #[cfg(feature = "desktop-profile")]
        Command::Account { .. } => {
            let status = if data["selected"] == true {
                "已选择账号"
            } else {
                "未选择账号"
            };
            lines.push(format!("{}  桌面端{status}", field(&data["service"])));
        }
        Command::Login { save, .. } => {
            let saved = if *save {
                "，已保存到 CLI 钥匙串"
            } else {
                ""
            };
            lines.push(format!("{} 登录成功{saved}", field(&data["service"])));
        }
        Command::Grades { .. } => {
            let grades = rows(&data["grades"]);
            lines.push(format!("共 {} 条成绩", grades.len()));
            for grade in grades {
                let score = if label(&grade["scoreText"]).is_empty() {
                    &grade["scoreNumeric"]
                } else {
                    &grade["scoreText"]
                };
                lines.push(format!(
                    "{}  {}  {} 学分  {}",
                    field(&grade["termCode"]),
                    field(&grade["name"]),
                    field(&grade["credits"]),
                    field(score)
                ));
            }
            if let Some(ranks) = data.get("rankings") {
                for (key, title) in [("preview", "预览"), ("result", "正式")] {
                    if ranks[key].is_null() {
                        lines.push(format!(
                            "{title}排名未能获取  {}",
                            field(&data["rankingErrors"][key])
                        ));
                    }
                    for rank in rows(&ranks[key]) {
                        lines.push(format!(
                            "{}  {title}加权成绩  {}  专业排名 {}/{}  班级排名 {}/{}",
                            field(&rank["termCode"]),
                            field(&rank["weighted"]["value"]),
                            field(&rank["weighted"]["majorRank"]),
                            field(&rank["majorSize"]),
                            field(&rank["weighted"]["classRank"]),
                            field(&rank["classSize"])
                        ));
                    }
                }
            }
        }
        Command::Timetable { .. } => {
            for schedule in rows(data) {
                lines.push(format!(
                    "{}  共 {} 条课程安排",
                    field(&schedule["term"]["code"]),
                    rows(&schedule["lessons"]).len()
                ));
                for lesson in rows(&schedule["lessons"]) {
                    let when = match lesson["day"].as_u64() {
                        Some(day @ 1..=7) => {
                            ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
                                [day as usize - 1]
                        }
                        _ => "时间未定",
                    };
                    lines.push(format!(
                        "{when}  {}–{} 节  {}  {}  {}  {}",
                        field(&lesson["startPeriod"]),
                        field(&lesson["endPeriod"]),
                        field(&lesson["name"]),
                        field(&lesson["location"]),
                        field(&lesson["teacher"]),
                        field(&lesson["weekText"])
                    ));
                }
            }
        }
        Command::Exams { .. } => {
            lines.push(format!(
                "{}  共 {} 场考试",
                field(&data["selected"]),
                rows(&data["items"]).len()
            ));
            for exam in rows(&data["items"]) {
                lines.push(format!(
                    "{}  {}  {}  座位 {}",
                    field(&exam["time"]),
                    field(&exam["name"]),
                    field(&exam["location"]),
                    field(&exam["seat"])
                ));
            }
        }
        Command::Classrooms { date: None, .. } => {
            lines.push(format!(
                "可查日期  {} 至 {}",
                field(&data["start"]),
                field(&data["end"])
            ));
            for campus in rows(&data["campuses"]) {
                lines.push(format!(
                    "{}  校区编号 {}  {} 个节次",
                    field(&campus["label"]),
                    field(&campus["value"]),
                    rows(&campus["periods"]).len()
                ));
                for building in rows(&campus["buildings"]) {
                    lines.push(format!(
                        "  {}  楼宇编号 {}",
                        field(&building["label"]),
                        field(&building["value"])
                    ));
                }
            }
            for kind in rows(&data["types"]) {
                lines.push(format!(
                    "{}  教室类型编号 {}",
                    field(&kind["label"]),
                    field(&kind["value"])
                ));
            }
        }
        Command::Classrooms { .. } => {
            for (field_name, title) in [
                ("rooms", "已确认可用"),
                ("unknown", "预约记录不完整，待确认"),
            ] {
                lines.push(format!("{title}  {} 间", rows(&data[field_name]).len()));
                for room in rows(&data[field_name]) {
                    lines.push(format!(
                        "{}  {}  {}  座位数 {}",
                        field(&room["building"]),
                        field(&room["name"]),
                        field(&room["kind"]),
                        field(&room["seats"])
                    ));
                }
            }
        }
        Command::Mail {
            command: Mail::Send { .. },
        } => {
            if data["preview"] == true {
                lines.push(format!(
                    "本地校验通过，未发送。收件地址 {} 个，附件 {} 个，共 {} 字节",
                    field(&data["recipients"]),
                    field(&data["attachments"]),
                    field(&data["attachmentBytes"])
                ));
            } else if data["alreadySent"] == true {
                lines.push("该请求已发送，本次未重复提交".into());
            } else if data["receiptSaved"] == false {
                lines.push("邮件已发送，回执保存失败，请勿重复提交".into());
            } else {
                lines.push("邮件已发送".into());
            }
        }
        Command::Mail {
            command: Mail::Attachments(_),
        } => {
            lines.push(format!(
                "可下载附件 {} 个",
                rows(&data["attachments"]).len()
            ));
            for file in rows(&data["attachments"]) {
                lines.push(format!(
                    "{}  {}  {} 字节",
                    field(&file["id"]),
                    field(&file["name"]),
                    field(&file["size"])
                ));
            }
        }
        Command::Mail {
            command: Mail::Download { .. },
        } => {
            lines.push(format!("附件已保存，共 {} 字节", field(&data["bytes"])));
        }
        Command::Mail {
            command: Mail::Sent { .. },
        } => folder(&mut lines, data, "已发送"),
        Command::Mail {
            command: Mail::Inbox { .. },
        } => {
            if let Some(boxes) = data.get("mailboxes") {
                for entry in rows(boxes) {
                    lines.push(format!(
                        "邮箱编号 {}  未读 {} 封",
                        field(&entry["mailbox"]["id"]),
                        field(&entry["mailbox"]["unread"])
                    ));
                    if entry["inbox"].is_null() {
                        lines.push(format!("收件箱未能获取  {}", field(&entry["error"])));
                    } else {
                        folder(&mut lines, &entry["inbox"], "收件箱");
                    }
                }
            } else {
                folder(&mut lines, data, "收件箱")
            }
        }
        Command::Network {
            command: Network::Status { .. },
        } => {
            let environment = match label(&data["environment"]) {
                "campus" => "校园网",
                "dorm" => "宿舍网",
                _ => "未识别网络",
            };
            let state = match label(&data["state"]) {
                "captive" => "等待认证",
                "online" => "已联网",
                _ => "状态未知",
            };
            let verification = match label(&data["verification"]) {
                "portal" => "认证门户",
                "internet" => "互联网连接",
                _ => "未验证",
            };
            lines.push(format!("{environment}  {state}  {verification}"));
            if data.get("error").is_some() {
                lines.push(field(&data["error"]));
            }
        }
        Command::Network {
            command: Network::Billing,
        } => {
            lines.push(format!(
                "余额 {} 元  已用流量 {}  可用流量 {}",
                field(&data["balance"]),
                field(&data["traffic"]["used"]),
                field(&data["traffic"]["available"])
            ));
            for subscription in rows(&data["subscriptions"]) {
                lines.push(format!(
                    "{}  {}  {}  {}",
                    field(&subscription["name"]),
                    field(&subscription["status"]),
                    field(&subscription["price"]),
                    field(&subscription["period"])
                ));
            }
            if data.get("notice").is_some() {
                lines.push(field(&data["notice"]));
            }
        }
        Command::Learning { .. } => {
            lines.push(format!("共 {} 门学习通课程", rows(&data["courses"]).len()));
            for course in rows(&data["courses"]) {
                lines.push(format!(
                    "{}  {}",
                    field(&course["id"]),
                    field(&course["name"])
                ));
            }
        }
    }
    if lines.is_empty() {
        "暂无记录".into()
    } else {
        lines.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn unknown_rooms_are_separate_from_verified_results() {
        use clap::Parser;
        let cli = crate::Cli::parse_from([
            "bjut",
            "classrooms",
            "--date",
            "2026-02-28",
            "--campus",
            "1",
            "--first",
            "1",
            "--last",
            "2",
        ]);
        let text = report(
            &cli.command,
            &json!({"rooms":[],"unknown":[{"name":"测试教室"}]}),
        );
        assert!(text.contains("已确认可用  0 间"));
        assert!(text.contains("待确认  1 间"));
    }
    #[test]
    fn zero_is_a_grade_and_remote_text_cannot_control_the_terminal() {
        let result = report(
            &Command::Grades { rankings: false },
            &json!({"grades":[{"scoreNumeric":0,"name":"测\n试\u{1b}[2J","credits":1}]}),
        );
        assert!(result.ends_with("学分  0"));
        assert_eq!(result.lines().count(), 2);
        assert!(!result.contains('\u{1b}'));
    }
}
