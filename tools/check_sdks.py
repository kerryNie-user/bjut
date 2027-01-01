"""Build independent Rust consumers in a temporary directory outside this checkout."""
import argparse
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = {"bjut-sdk": "grades", "chaoxing-sdk": "courses"}
FORBIDDEN = {"axum", "axum-core", "rusqlite", "libsqlite3-sys", "wry", "tao",
             "bjut-server", "bjut-cli", "bjut-profile", "keyring", "octocrab", "notify-rust", "secret-service", "keyring-core", "sqlx", "diesel"}


def command(cwd, *args, **kwargs):
    return subprocess.run(args, cwd=cwd, check=True, text=True, **kwargs)


def check_clients(offline):
    """Check the actual features consumed by each shipping binary, excluding tests."""
    options = ["--offline"] if offline else []
    for client in ("bjut-server", "bjut-cli"):
        extra = ["--features", "protected-ui"] if client == "bjut-server" else []
        output = command(ROOT, "cargo", "tree", "--locked", *options, "-p", client, *extra,
                         "--edges", "normal,build", "--prefix", "none", "--format", "{p}|{f}",
                         capture_output=True).stdout
        names = set()
        for line in output.splitlines():
            if not line.strip():
                continue
            package, features = line.rsplit("|", 1)
            name = package.split()[0]
            names.add(name)
            if name in EXAMPLES and "test-support" in features:
                raise RuntimeError(f"Test fixtures enabled in {client} for {name}")
        if not set(EXAMPLES) <= names:
            raise RuntimeError(f"{client} must consume both SDKs")
        if "bjut-profile" not in names:
            raise RuntimeError(f"{client} must share the application credential store")
        if client == "bjut-cli":
            # The optional local account selector may read existing settings
            # with SQLite. The standalone binary still has no database code.
            bare = command(ROOT, "cargo", "tree", "--locked", *options, "-p", client,
                           "--no-default-features", "--edges", "normal,build", "--prefix", "none",
                           "--format", "{p}", capture_output=True).stdout
            portable = {line.split()[0] for line in bare.splitlines() if line.strip()}
            if portable & {"bjut-profile", "rusqlite", "libsqlite3-sys"}:
                raise RuntimeError("Standalone CLI unexpectedly includes desktop storage")
            desktop = {"bjut-server", "axum", "wry", "tao", "octocrab"}
            if names & desktop:
                raise RuntimeError(f"Desktop dependencies in CLI: {sorted(names & desktop)}")
        elif "bjut-cli" in names:
            raise RuntimeError("The desktop backend must not depend on the CLI")
        print(f"{client}: both production SDKs, no test fixture features", flush=True)


def check(package, example, temp, target, offline):
    # Never join the application workspace. Only the SDK directory and license
    # are copied. Relative links back to the desktop must fail here.
    work = temp / package
    sdk = work / "crates" / package
    source = ROOT / "crates" / package
    if any(path.is_symlink() for path in source.rglob("*")):
        raise RuntimeError(f"{package} must be self-contained")
    shutil.copytree(source, sdk, ignore=shutil.ignore_patterns("target", "Cargo.lock"))
    shutil.copy2(ROOT / "LICENSE", work)
    shutil.copy2(ROOT / "Cargo.lock", work)
    binary = "consumer-" + package
    libraries = ['tokio = { version = "1", features = ["macros", "rt-multi-thread"] }',
                 'zeroize = "1"', 'rpassword = { version = "8", optional = true }']
    (work / "Cargo.toml").write_text(
        f'[workspace]\n[package]\nname = "{binary}"\nversion = "0.0.0"\n'
        'edition = "2024"\npublish = false\n[features]\n'
        f'test-support = ["{package}/test-support"]\ninteractive = ["dep:rpassword"]\n[dependencies]\n'
        f'{package} = {{path = "crates/{package}"}}\n' +
        "\n".join(libraries) + '\n[profile.dev]\ndebug = 0\n', encoding="utf-8")
    (work / "src").mkdir()
    shutil.copy2(sdk / "examples" / (example + ".rs"), work / "src/main.rs")
    # Type-check the snippets against the same isolated dependency graph.
    readme = (sdk / "README.md").read_text(encoding="utf-8")
    snippets = re.findall(r"^```rust\n(.*?)^```$", readme, re.MULTILINE | re.DOTALL)
    if not snippets:
        raise RuntimeError(f"Missing Rust examples in {package}/README.md")
    with (work / "src/main.rs").open("a", encoding="utf-8") as main_rs:
        for i, code in enumerate(snippets):
            main_rs.write(f"\npub mod guide_{i} {{\n{code}\n}}\n")
    opts = ["--offline"] if offline else []
    env = dict(os.environ, CARGO_TARGET_DIR=str(target))
    manifest = str(sdk / "Cargo.toml")
    meta = command(work, "cargo", "metadata", "--format-version", "1", "--no-deps",
                   "--manifest-path", manifest, *opts, env=env, capture_output=True)
    entry = next(pkg for pkg in json.loads(meta.stdout)["packages"] if pkg["name"] == package)
    # Include direct dependencies from every target, even on a single-platform runner.
    direct = {dep["name"] for dep in entry["dependencies"]}
    tree = command(work, "cargo", "tree", *opts, "--manifest-path", manifest, "-p", package, "--all-features",
                   "--edges", "normal,build", "--prefix", "none", "--format", "{p}",
                   env=env, capture_output=True).stdout
    names = {line.split()[0] for line in tree.splitlines() if line.strip()}
    disallowed = (names | direct) & (FORBIDDEN | (set(EXAMPLES) - {package}))
    if disallowed:
        raise RuntimeError(f"Unexpected dependencies in {package}: {sorted(disallowed)}")
    command(work, "cargo", "check", *opts, "--locked", "-q", "-p", binary, "--features", "interactive", env=env)
    command(work, "cargo", "build", *opts, "--locked", "-q", "-p", binary, "--features", "test-support", env=env)
    exe = target / "debug" / (binary + (".exe" if os.name == "nt" else ""))
    home = work / "empty"
    home.mkdir()
    isolated = {key: os.environ[key] for key in ("PATH", "SystemRoot", "WINDIR", "TEMP", "TMP")
                if key in os.environ}
    for key in ("HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "XDG_DATA_HOME"):
        isolated[key] = str(home)
    args = [str(exe)]
    if sys.platform == "darwin" and Path("/usr/bin/sandbox-exec").is_file():
        args = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)(deny file-write*)"] + args
    command(home, *args, env=isolated, stdin=subprocess.DEVNULL, timeout=30)
    if list(home.iterdir()):
        raise RuntimeError(f"{package} wrote to its runtime directory")
    print(f"{package}: verified external consumer, {len(snippets)} snippets, {len(names)} packages, empty runtime directory", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--target-dir", type=Path, help="Reuse a local Cargo build cache")
    options = parser.parse_args()
    check_clients(options.offline)
    with tempfile.TemporaryDirectory(prefix="bjut-consumers-") as directory:
        temp = Path(directory)
        target = (options.target_dir or temp / "target").resolve()
        for package, example in EXAMPLES.items():
            check(package, example, temp, target, options.offline)


if __name__ == "__main__":
    main()
