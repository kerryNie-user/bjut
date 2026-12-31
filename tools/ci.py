"""Check the exact tree and avoid a second full run after promoting a release."""
import json
import os
import subprocess
from pathlib import Path

import release


def previous_run(sha, version):
    branch = "build/bjut-" + version
    query = f"actions/workflows/{release.WORKFLOW}/runs?head_sha={sha}&event=push"
    try:
        for run in release.api(query)["workflow_runs"]:
            if run.get("head_branch") == branch and run.get("conclusion") == "success":
                return release.verified_build(run, sha, branch)
    except (KeyError, TypeError, ValueError, OSError, subprocess.SubprocessError):
        print("未能确认同一提交的全部检查，重新运行。")
    return None


def plan():
    sha = release.output("git", "rev-parse", "HEAD")
    version = release.audit(sha)
    promoted = None
    if (os.environ["GITHUB_EVENT_NAME"] == "push" and os.environ["GITHUB_REF"] == "refs/heads/main"
            and os.environ["GITHUB_REPOSITORY"] == release.REPO):
        promoted = previous_run(sha, version)
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as out:
        print("matrix=" + json.dumps({"include": release.TARGETS}), file=out)
        print("reuse=" + ("true" if promoted else "false"), file=out)
    if promoted:
        with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as out:
            print(f"此提交已通过 [完整发布检查](https://github.com/{release.REPO}/actions/runs/{promoted})。", file=out)


if __name__ == "__main__":
    plan()
