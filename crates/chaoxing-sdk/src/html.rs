use crate::Value;
use scraper::{ElementRef, Html, Selector};
pub fn selector(select: &str) -> Selector {
    Selector::parse(select).expect("static selector")
}
pub fn attr<'a>(html: &'a Html, select: &str, name: &str) -> Option<&'a str> {
    html.select(&selector(select)).next()?.value().attr(name)
}
pub fn text(el: ElementRef<'_>) -> String {
    el.text().collect::<String>().trim().to_string()
}
pub fn string(v: &Value) -> String {
    match v {
        Value::String(s) => s.trim().to_string(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}
