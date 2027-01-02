#!/usr/bin/env python3
"""Zero-dependency HTTP helper for BiO Headless mode (ADR-0078)."""

import json
import os
import sys
import urllib.error
import urllib.request

BASE_URL = os.environ.get("BIO_URL", "http://127.0.0.1:5199").rstrip("/")
TOKEN = os.environ.get("BIO_HEADLESS_TOKEN", "").strip()


def request(method: str, path: str, body=None, session_id: str = ""):
    headers = {"Accept": "application/json"}
    if TOKEN:
        headers["Authorization"] = f"Bearer {TOKEN}"
    if session_id:
        headers["X-Bio-Session-Id"] = session_id
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{BASE_URL}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
            return resp.status, payload
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            payload = json.loads(raw)
        except Exception:
            payload = {"error": {"code": f"http-{exc.code}", "message": raw}}
        return exc.code, payload


def usage() -> int:
    print(
        "Usage:\n"
        "  bio_call.py [--session <id>] health\n"
        "  bio_call.py [--session <id>] profile\n"
        "  bio_call.py [--session <id>] bundles\n"
        "  bio_call.py [--session <id>] switch <profileId> [--confirm]\n"
        "  bio_call.py [--session <id>] tools [--owner <namespace>]\n"
        "  bio_call.py [--session <id>] openapi\n"
        "  bio_call.py [--session <id>] call <toolName> [jsonArgs] [--confirm]\n"
        "  bio_call.py sessions | session-new [id] | session-del <id>\n"
        "  bio_call.py [--session <id>] job-solve [jsonPayload] | jobs | job <id> | job-cancel <id>",
        file=sys.stderr,
    )
    return 2


def main(argv: list[str]) -> int:
    session_id = os.environ.get("BIO_SESSION_ID", "").strip()
    args_in = list(argv)
    if len(args_in) >= 2 and args_in[0] == "--session":
        session_id = args_in[1]
        args_in = args_in[2:]
    if not args_in or args_in[0] in ("-h", "--help"):
        return usage()
    cmd = args_in[0]
    rest = args_in[1:]
    if cmd == "health":
        status, body = request("GET", "/api/health")
    elif cmd == "profile":
        status, body = request("GET", "/api/profile", session_id=session_id)
    elif cmd == "bundles":
        status, body = request("GET", "/api/bundles", session_id=session_id)
    elif cmd == "openapi":
        status, body = request("GET", "/api/openapi.json", session_id=session_id)
    elif cmd == "tools":
        status, body = request("GET", "/api/tools", session_id=session_id)
        if status == 200 and "--owner" in rest:
            idx = rest.index("--owner")
            owner = rest[idx + 1] if idx + 1 < len(rest) else ""
            body["tools"] = [t for t in body.get("tools", []) if t.get("owner") == owner]
    elif cmd == "switch":
        if not rest:
            return usage()
        payload = {"profileId": rest[0]}
        if "--confirm" in rest:
            payload["confirm"] = True
        status, body = request("POST", "/api/profile/switch", payload, session_id=session_id)
    elif cmd == "call":
        if not rest:
            return usage()
        name = rest[0]
        confirm = "--confirm" in rest[1:]
        arg_tokens = [a for a in rest[1:] if a != "--confirm"]
        args = json.loads(arg_tokens[0]) if arg_tokens else {}
        payload = {"name": name, "arguments": args}
        if confirm:
            payload["confirmed"] = True
        status, body = request("POST", "/api/tools/call", payload, session_id=session_id)
    elif cmd == "sessions":
        status, body = request("GET", "/api/sessions")
    elif cmd == "session-new":
        payload = {"id": rest[0]} if rest else {}
        status, body = request("POST", "/api/sessions", payload)
    elif cmd == "session-del":
        if not rest:
            return usage()
        status, body = request("DELETE", f"/api/sessions/{rest[0]}")
    elif cmd == "jobs":
        status, body = request("GET", "/api/jobs")
    elif cmd == "job":
        if not rest:
            return usage()
        status, body = request("GET", f"/api/jobs/{rest[0]}")
    elif cmd == "job-cancel":
        if not rest:
            return usage()
        status, body = request("POST", f"/api/jobs/{rest[0]}/cancel", {})
    elif cmd == "job-solve":
        extra = json.loads(rest[0]) if rest else {}
        extra["kind"] = "solve"
        status, body = request("POST", "/api/jobs", extra, session_id=session_id)
    else:
        return usage()

    print(json.dumps(body, ensure_ascii=False, indent=2))
    if status >= 400:
        return 1
    if isinstance(body, dict) and body.get("ok") is False:
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
