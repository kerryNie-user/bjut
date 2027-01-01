//! Only exercise code paths that finish before accessing a network or keychain.
use serde_json::Value;
use std::{
    io::Write,
    process::{Command, Output, Stdio},
};

fn cli(args: &[&str], input: &[u8]) -> Output {
    let root = tempfile::tempdir().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_bjut"))
        .env("GRADE_ARCHIVE_DATABASE", root.path().join("grades.sqlite"))
        .env("HOME", root.path())
        .env("USERPROFILE", root.path())
        .env("LOCALAPPDATA", root.path())
        .env("APPDATA", root.path())
        .env("XDG_DATA_HOME", root.path())
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    child.wait_with_output().unwrap()
}

const COMMANDS: &[&[&str]] = &[
    &["login"],
    &["grades"],
    &["timetable"],
    &["exams"],
    &["classrooms"],
    &["mail", "inbox"],
    &["network", "status"],
    &["network", "billing"],
    &["learning", "courses"],
];

fn expect_error(result: Output, exit: i32, code: &str) {
    assert_eq!(result.status.code(), Some(exit));
    assert!(result.stdout.is_empty());
    let error: Value = serde_json::from_slice(&result.stderr).unwrap();
    assert_eq!(error["code"], code);
    assert_eq!(error.as_object().unwrap().len(), 2);
    assert!(!error.to_string().contains("untrusted-input"));
}

#[test]
fn help_works_without_a_desktop_or_credentials() {
    for command in COMMANDS {
        let result = cli(&[&command[..], &["--help"]].concat(), b"");
        assert!(result.status.success());
        assert!(result.stderr.is_empty());
        let help = String::from_utf8(result.stdout).unwrap();
        assert!(help.contains(&command.join(" ")));
        assert!(!help.contains("--password"));
    }
}

#[test]
fn noninteractive_input_requires_explicit_opt_in_and_two_lines() {
    for command in COMMANDS {
        if *command == ["network", "status"] {
            continue;
        }
        expect_error(
            cli(&[&["--json"], &command[..]].concat(), b""),
            3,
            "NEEDS_INTERACTION",
        );
        expect_error(
            cli(
                &[&["--json", "--credentials-stdin"], &command[..]].concat(),
                b"untrusted-input\n",
            ),
            2,
            "INVALID_INPUT",
        );
    }
}

#[test]
fn invalid_options_are_rejected_before_reading_credentials_without_echoing() {
    for args in &[
        &["login", "--password", "untrusted-input"][..],
        &["grades", "untrusted-input"],
        &["login", "--save", "--saved"],
        &["login", "--service", "learning", "--webvpn"],
        &["learning", "courses", "--webvpn"],
        &["classrooms", "--date", "2026-01-01"],
        &["classrooms", "--building", "untrusted-input"],
        &[
            "classrooms",
            "--date",
            "2026-03-01",
            "--campus",
            "1",
            "--first",
            "0",
            "--last",
            "1",
        ],
        &[
            "classrooms",
            "--date",
            "2026-03-01",
            "--campus",
            "1",
            "--first",
            "4",
            "--last",
            "3",
        ],
        &[
            "classrooms",
            "--date",
            "2026-03-01",
            "--end-date",
            "2026-02-01",
            "--campus",
            "1",
            "--first",
            "1",
            "--last",
            "3",
        ],
        &["mail", "inbox", "--start", "30"],
        &[
            "mail",
            "inbox",
            "--mailbox",
            "test",
            "--start",
            "4294967295",
        ],
        &["timetable", "--term", "untrusted-input"],
        &["exams", "--term", "untrusted-input"],
    ] {
        expect_error(
            cli(&[&args[..], &["--json"]].concat(), b""),
            2,
            "INVALID_INPUT",
        );
    }
}

#[test]
fn desktop_mode_does_not_prompt_or_fall_back_to_another_account() {
    for command in [
        ["mail", "inbox"],
        ["learning", "courses"],
        ["network", "billing"],
    ] {
        expect_error(
            cli(&["--json", "--desktop", command[0], command[1]], b""),
            3,
            "NO_DESKTOP_ACCOUNT",
        );
    }
    for mode in ["--credentials-stdin", "--manual", "--saved", "--save"] {
        expect_error(
            cli(&["login", "--desktop", mode, "--json"], b""),
            2,
            "INVALID_INPUT",
        );
    }
}

#[test]
fn send_preview_validates_locally_and_confirmation_requires_a_unique_id() {
    let content =
        br#"{"to":["person@example.invalid"],"subject":"untrusted-input","text":"Hello"}"#;
    let preview = cli(&["mail", "send", "--desktop", "--json"], content);
    assert!(preview.status.success());
    assert!(preview.stderr.is_empty());
    let response: Value = serde_json::from_slice(&preview.stdout).unwrap();
    assert_eq!(response["preview"], true);
    assert_eq!(response["sent"], false);
    assert!(!response.to_string().contains("untrusted-input"));
    assert!(!response.to_string().contains("person@"));
    expect_error(
        cli(
            &["mail", "send", "--desktop", "--confirm", "--json"],
            content,
        ),
        2,
        "INVALID_INPUT",
    );
    expect_error(
        cli(&["mail", "send", "--desktop", "--json"], b"untrusted-input"),
        2,
        "INVALID_INPUT",
    );
    expect_error(
        cli(&["mail", "send", "--credentials-stdin", "--json"], content),
        2,
        "INVALID_INPUT",
    );
}

#[cfg(feature = "desktop-profile")]
#[test]
fn profile_status_works_offline_and_exposes_no_credentials() {
    let response = cli(&["account", "--json", "--service", "my"], b"");
    assert!(response.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&response.stdout).unwrap(),
        serde_json::json!({"service":"my","selected":false,"source":"desktop"})
    );
}
