"""Opt-in local HTTP parity check. Uses synthetic comments and an external EXP-10."""

import argparse
import json
from pathlib import Path
import secrets
import socket
import subprocess
import threading
import time

import uvicorn

from civiclens_nlp.api import ServiceConfig, create_app
from civiclens_nlp.artifacts import load_checkpoint
from civiclens_nlp.predict import analyze_batch_with_checkpoint
from synthetic_fixtures import make_collection_batch

SHA256 = "3832f5c2409e3ab860bf5f6c8e0ad32dd3aea1ff6d96095e01890f1361274378"
EXTENSION = Path(__file__).resolve().parents[2] / "components" / "chrome-extension"


def synthetic_request(size: int, replies: bool, wide: bool = False) -> dict:
    samples = ["Sana po ayusin ang kalsada.", "Thank you!", "NA", "Please fix po 🙏", "@demo"]
    comments = []
    for i in range(size):
        reply = i % 5 == 1
        comments.append({
            "commentRef": f"c{i+1}",
            "kind": "reply" if reply else "top_level",
            "parentRef": f"c{i}" if reply else None,
            "text": samples[i % len(samples)] + (" 🙂" * 600 if wide else ""),
        })
    batch = make_collection_batch(
        comments=comments, status="partial",
        issues=[{"code": "collection_stalled", "message": "Synthetic partial batch."}],
    )
    return {"schemaVersion": 1, "batch": batch, "scope": {"includeRepliesInAnalysis": replies}}


def main(checkpoint_dir: Path) -> None:
    # Direct UI test invocation bypasses npm's test:app build step.
    subprocess.run(["node", "build-app.mjs", "--test"], cwd=EXTENSION, check=True, timeout=90)
    checkpoint = load_checkpoint(checkpoint_dir, verify_sha256=True, expected_sha256=SHA256)
    requests = [synthetic_request(5, False), synthetic_request(5, True),
                synthetic_request(2000, False), synthetic_request(400, True, wide=True)]
    token = secrets.token_urlsafe(32)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        config = ServiceConfig(api_token=token, port=port, expected_sha256=SHA256)
        app = create_app(config, checkpoint=checkpoint)
        server = uvicorn.Server(uvicorn.Config(app, host=config.host, port=port,
                                               access_log=False, log_level="error"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 15
            while not server.started:
                if not thread.is_alive() or time.monotonic() >= deadline:
                    raise RuntimeError("Loopback startup failed")
                time.sleep(0.05)
            # A private pipe keeps the ephemeral token out of process arguments and files.
            client = subprocess.run(
                ["node", "tests/loopback-smoke.ts"], cwd=EXTENSION, check=True,
                input=json.dumps({"port": port, "token": token, "requests": requests}),
                stdout=subprocess.PIPE, text=True, encoding="utf-8", timeout=90,
            )
            subprocess.run(
                ["node", "tests/native-loopback-ui.test.ts", "--local-service"],
                cwd=EXTENSION, check=True, input=json.dumps({"port": port, "token": token}),
                text=True, encoding="utf-8", timeout=75,
            )
        finally:
            server.should_exit = True
            thread.join(timeout=10)
    results = json.loads(client.stdout)
    for request, actual in zip(requests, results, strict=True):
        expected = analyze_batch_with_checkpoint(request, checkpoint)
        for key in ("counts", "classifications", "capabilities", "scope", "providerVersion"):
            if actual[key] != expected[key]:
                raise AssertionError(f"HTTP parity failed for {key}")
        print("Matched frozen inference", actual["counts"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint_dir", type=Path)
    main(parser.parse_args().checkpoint_dir)
