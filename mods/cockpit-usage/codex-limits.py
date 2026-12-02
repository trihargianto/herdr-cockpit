"""Read Codex account quota windows through the CLI's stdio App Server."""

import asyncio
import json
import math
import subprocess


async def send(server, method, params=None, *, request_id=None):
    message = {"method": method, "params": params or {}}
    if request_id is not None:
        message["id"] = request_id
    server.stdin.write((json.dumps(message) + "\n").encode())
    await server.stdin.drain()


async def result(server, request_id):
    while line := await server.stdout.readline():
        message = json.loads(line)
        if message.get("id") == request_id and ("result" in message or "error" in message):
            return message.get("result")
    return None


async def read_limits(server):
    await send(server, "initialize", {
        "clientInfo": {"name": "herdr_cockpit", "title": "Herdr Cockpit", "version": "1"},
    }, request_id=1)
    if await result(server, 1) is None:
        return {}
    await send(server, "initialized")
    await send(server, "account/rateLimits/read", request_id=2)
    response = await result(server, 2) or {}
    limits = (response.get("rateLimitsByLimitId") or {}).get("codex") or response.get("rateLimits") or {}
    windows = {}
    names = {300: "five", 10080: "week"}
    for window in (limits.get("primary"), limits.get("secondary")):
        if not isinstance(window, dict):
            continue
        name = names.get(window.get("windowDurationMins"))
        pct = window.get("usedPercent")
        reset = window.get("resetsAt")
        if name and isinstance(pct, (int, float)) and math.isfinite(pct):
            windows[name] = {
                "pct": max(0, min(100, round(pct))),
                "resetAt": reset * 1000 if isinstance(reset, (int, float)) and math.isfinite(reset) and reset > 0 else None,
            }
    return windows


async def main():
    try:
        server = await asyncio.create_subprocess_exec(
            "codex", "app-server", "--listen", "stdio://",
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
    except OSError:
        return {}
    try:
        return await asyncio.wait_for(read_limits(server), timeout=8)
    except (OSError, ValueError, asyncio.TimeoutError):
        return {}
    finally:
        if server.returncode is None:
            try:
                server.kill()
            except ProcessLookupError:
                pass
        await server.wait()


if __name__ == "__main__":
    print(json.dumps(asyncio.run(main())))
