#!/usr/bin/env python3
"""Zero-dependency HTTP helper for BiO Headless mode (ADR-0078)."""

import json
import os
import sys
import urllib.error
import urllib.request

BASE_URL = os.environ.get("BIO_URL", "http://127.0.0.1:5199").rstrip("/")
TOKEN = os.environ.get("BIO_HEADLESS_TOKEN", "").strip()


def request(method: str, path: str, body=None):
    headers = {"Accept": "application/json"}
    if TOKEN:
        headers["Authorization"] = f"Bearer {TOKEN}"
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
        "  bio_call.py health\n"
        "  bio_call.py profile\n"
        "  bio_call.py suites\n"
        "  bio_call.py switch <profileId> [--confirm]\n"
        "  bio_call.py tools [--owner <namespace>]\n"
        "  bio_call.py openapi\n"
        "  bio_call.py call <toolName> [jsonArgs] [--confirm]",
        file=sys.stderr,
    )
    return 2


def main(argv: list[str]) -> int:
    if not argv or argv[0] in ("-h", "--help"):
        return usage()
    cmd = argv[0]
    rest = argv[1:]
    if cmd == "health":
        status, body = request("GET", "/api/health")
    elif cmd == "profile":
        status, body = request("GET", "/api/profile")
    elif cmd == "suites":
        status, body = request("GET", "/api/suites")
    elif cmd == "openapi":
        status, body = request("GET", "/api/openapi.json")
    elif cmd == "tools":
        status, body = request("GET", "/api/tools")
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
        status, body = request("POST", "/api/profile/switch", payload)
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
        status, body = request("POST", "/api/tools/call", payload)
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
