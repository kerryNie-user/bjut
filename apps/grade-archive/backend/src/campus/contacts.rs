use super::{invalid, outgoing::valid_address};
use crate::{App, Result, Value, accounts::Service, digest, error::Input, json};
use axum::{Json, extract::State};
use serde::Deserialize;
use std::collections::HashMap;

// Portal mailbox IDs can change on login. Bind local names to the MY user
// and mailbox address, never to a session, display name or subject.
pub(super) fn owner(user: &str, address: &str) -> String {
    digest(format!(
        "mail-contact\0{user}\0{}",
        address.to_ascii_lowercase()
    ))
}

// Enrich a copy, so even a cached portal response reflects the latest edits.
pub(super) fn attach(app: &App, user: &str, overview: &mut Value) -> Result<()> {
    let Some(boxes) = overview["mailboxes"].as_array_mut() else {
        return Ok(());
    };
    let db = app.db.lock();
    let mut query = db.prepare("SELECT contact, name FROM mail_contact_names WHERE owner=?")?;
    for mailbox in boxes {
        let Some(address) = mailbox["address"].as_str().filter(|a| valid_address(a)) else {
            continue;
        };
        let scope = owner(user, address);
        let names = query
            .query_map([&scope], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        mailbox["contactBook"] = json!({"scope": scope, "names": names});
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    mailbox: String,
    scope: String,
    contact: String,
    name: String,
}

pub(super) async fn save(State(app): State<App>, Input(value): Input) -> Result<Json<Value>> {
    let edit: Edit = serde_json::from_value(value).map_err(|_| invalid())?;
    let name = edit.name.trim();
    if !valid_address(&edit.mailbox)
        || !valid_address(&edit.contact)
        || edit.name.chars().any(char::is_control)
        || name.encode_utf16().count() > 40
    {
        return Err(invalid());
    }
    let account = app.campus.account(&app, Service::My)?;
    let scope = owner(&account.name, &edit.mailbox);
    if scope != edit.scope {
        return Err(crate::Error::invalid("邮箱已变化，请刷新后重新备注"));
    }
    account.check(&app)?;
    let contact = edit.contact.to_ascii_lowercase();
    let db = app.db.lock();
    if name.is_empty() {
        db.execute(
            "DELETE FROM mail_contact_names WHERE owner=? AND contact=?",
            [&scope, &contact],
        )?;
    } else {
        db.execute(
            "INSERT INTO mail_contact_names(owner, contact, name) VALUES(?,?,?)
             ON CONFLICT(owner, contact) DO UPDATE SET name=excluded.name",
            [&scope, &contact, name],
        )?;
    }
    Ok(Json(json!({"name": name})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, fixture};

    const PATH: &str = "/api/mail/contact-name";

    fn book(app: &App, user: &str, mailbox: &str) -> Value {
        let mut data = json!({"mailboxes":[{"address":mailbox}]});
        attach(app, user, &mut data).unwrap();
        data["mailboxes"][0]["contactBook"].take()
    }

    async fn cached_mailbox(app: &App, id: &str) -> Value {
        let account = app.campus.account(app, Service::My).unwrap();
        let original =
            json!({"unread":0,"mailboxes":[{"id":id, "address":"me@example.org", "unread":0}]});
        *account.inbox.lock().await = Some((std::time::Instant::now(), original.clone()));
        let (status, result) = call(app, "/api/mail", "POST", json!({"refresh":false})).await;
        assert_eq!(status, 200);
        assert_eq!(account.inbox.lock().await.as_ref().unwrap().1, original);
        result["mailboxes"][0]["contactBook"].clone()
    }

    #[tokio::test]
    async fn cached_overview_reflects_edits_after_database_reopen_and_mailbox_id_change() {
        let (dir, app) = fixture();
        app.db.set("my_username", "first").unwrap();
        let before = cached_mailbox(&app, "one").await;
        assert_eq!(before["names"], json!({}));
        let edit = json!({"mailbox":"me@example.org","scope":before["scope"],
            "contact":"a@example.org","name":"课设指导"});
        assert_eq!(call(&app, PATH, "POST", edit).await.0, 200);
        let (status, updated) = call(&app, "/api/mail", "POST", json!({"refresh":false})).await;
        assert_eq!(status, 200);
        let names = json!({"a@example.org":"课设指导"});
        assert_eq!(updated["mailboxes"][0]["contactBook"]["names"], names);
        drop(app);
        let reopened =
            crate::Server::open(dir.path().join("grades.sqlite"), dir.path().to_owned()).unwrap();
        let after = cached_mailbox(&reopened, "two").await;
        assert_eq!(after["scope"], before["scope"]);
        assert_eq!(after["names"], names);
    }

    #[tokio::test]
    async fn names_survive_login_and_are_private_to_one_user_and_mailbox() {
        let (_dir, app) = fixture();
        app.db.set("my_username", "first").unwrap();
        let mailbox = "me@example.org";
        let scope = book(&app, "first", mailbox)["scope"].clone();
        let mut edit =
            json!({"mailbox":mailbox,"scope":scope,"contact":"A@example.org","name":"  老师  "});
        let (code, result) = call(&app, PATH, "POST", edit.clone()).await;
        assert_eq!(code, 200);
        assert_eq!(result["name"], "老师");
        app.campus.clear();
        assert_eq!(
            book(&app, "first", "ME@example.org")["names"],
            json!({"a@example.org":"老师"})
        );
        assert_eq!(book(&app, "second", mailbox)["names"], json!({}));
        assert_eq!(book(&app, "first", "other@example.org")["names"], json!({}));
        app.db.set("my_username", "second").unwrap();
        assert_eq!(call(&app, PATH, "POST", edit.clone()).await.0, 400);
        app.db.set("my_username", "first").unwrap();
        edit["contact"] = json!("a@example.org");
        edit["name"] = json!("张老师");
        assert_eq!(call(&app, PATH, "POST", edit.clone()).await.0, 200);
        assert_eq!(
            book(&app, "first", mailbox)["names"],
            json!({"a@example.org":"张老师"})
        );
        edit["name"] = json!(" ");
        assert_eq!(call(&app, PATH, "POST", edit).await.0, 200);
        assert_eq!(book(&app, "first", mailbox)["names"], json!({}));
    }

    #[tokio::test]
    async fn invalid_or_stale_edits_do_not_change_names() {
        let (_dir, app) = fixture();
        app.db.set("my_username", "first").unwrap();
        let mailbox = "me@example.org";
        let scope = owner("first", mailbox);
        for (field, value) in [
            ("name", json!("a\nb")),
            ("name", json!("长".repeat(41))),
            ("contact", json!("李老师")),
            ("contact", json!("me@domain")),
            ("mailbox", json!("someone@example.org")),
            ("scope", json!("other")),
        ] {
            let mut edit =
                json!({"mailbox":mailbox,"scope":scope,"contact":"a@example.org","name":"老师"});
            edit[field] = value;
            assert_eq!(call(&app, PATH, "POST", edit).await.0, 400);
        }
        assert_eq!(book(&app, "first", mailbox)["names"], json!({}));
    }
}
