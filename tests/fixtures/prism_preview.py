"""Offline contract checks for OpenTV's preview deployment. Intercept before any HTTP."""
from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qsl, urlsplit

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import prism_dev_warp as prism

spec = importlib.util.spec_from_file_location("preview", SCRIPTS / "deploy-templates-dev.py")
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class PreviewTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.manifest = {
            "schemaVersion": 1, "commit": "a" * 40, "withdrawn": [],
            "templates": [{"id": "night", "card": {"name": "Ferry", "nodes": [{"id": "n"}]}}],
        }
        self.live = {
            "resourceId": "tv", "environment": "dev", "channel": "default", "schemaId": "template-schema",
            "publicationId": "before", "versionId": "current", "version": "0.8.0", "defaultLocale": "zh-CN",
            "content": {k: {"pageId": "templates.opentv", "templates": [{"id": "custom", "name": k}]}
                        for k in ("en", "zh-CN", "fr")},
        }
        self.config = prism.PrismWarpConfig(
            "preview", "workspace", "tv", "templates", "https://warp.invalid/machine", "machine",
            "https://warp.invalid/channel", "read", "https://dev.invalid/templates/main.json",
        )
        self.commands = []
        self.draft = None
        self.contents = {}
        self.lose_reply = None
        self.changed_head = False
        self.stale_delivery = False
        self.prior = []
        self.request_ids = []
        self.last_live = None

    def run_sync(self, mode="publish"):
        (self.root / "opentv-templates.json").write_text(json.dumps(self.manifest), encoding="utf-8")
        with patch.object(prism.PrismWarpConfig, "from_env", return_value=self.config), \
                patch.object(prism.PrismDevWarpClient, "_request", self.request), \
                patch("time.sleep"), redirect_stdout(io.StringIO()):
            return deploy.main(["--staged-dir", str(self.root), "--mode", mode])

    def request(self, url, *, method, warp_token, include_prism_auth, body, content_type):
        parsed = urlsplit(url)
        self.assertEqual(parsed.hostname, "warp.invalid")
        if parsed.path == "/channel/templates/main.json":
            self.assertEqual((method, warp_token, include_prism_auth), ("GET", "read", False))
            reply = self.last_live or self.live
            self.last_live = None
        else:
            self.assertEqual((warp_token, include_prism_auth), ("machine", True))
            if parsed.path == "/machine/api/machine/v1/whoami":
                reply = {"id": "actor", "workspaceId": "workspace", "resourceIds": ["tv"],
                         "scopes": ["content:read", "content:write", "dev:publish"]}
            else:
                self.assertEqual(parsed.path, "/machine/api/machine/v1/editorial")
                if method == "GET":
                    reply = self.query(dict(parse_qsl(parsed.query)))
                else:
                    self.assertEqual((method, content_type), ("POST", "application/json"))
                    cmd = json.loads(body)
                    self.assertEqual(cmd["resourceId"], "tv")
                    if not cmd.get("operation"):
                        raise prism.PrismWarpError("HTTP 400: operation is required")
                    reply = self.write(cmd)
                    if self.lose_reply == cmd["operation"]:
                        self.lose_reply = None
                        self.last_live = None
                        raise prism.PrismWarpError("lost reply")
        return 200, json.dumps(reply).encode()

    def query(self, query):
        self.assertEqual(query["resourceId"], "tv")
        kind = query.get("kind")
        if not kind:
            return {}
        if kind == "resource":
            head = {"channel": "default", "environment": "dev", "delivery_status": "succeeded",
                    "schema_id": "template-schema", "version_id": self.live["versionId"],
                    "version_revision": 2, "current_publication_id": self.live["publicationId"]}
            if self.changed_head and self.draft:
                head["current_publication_id"] = "other"
            return {"resource": {"id": "tv", "workspace_id": "workspace"}, "heads": [head]}
        if kind == "version":
            if self.draft:
                self.assertEqual(query["id"], self.draft["id"])
            return {"items": [self.draft] if self.draft else []}
        if kind == "publications":
            self.assertEqual((query["environment"], query["channel"]), ("dev", "default"))
            if "versionId" in query:
                self.assertEqual(query["versionId"], self.draft["id"])
                return {"items": [row for row in self.prior if row["version_id"] == query["versionId"]]}
            return {"items": self.prior}
        self.assertEqual((kind, query["type"], query["id"]), ("content", "version", self.draft["id"]))
        return {"content": {"content": self.contents[query["locale"]]}}

    def write(self, cmd):
        op = cmd["operation"]
        self.commands.append(op)
        if op == "create-version":
            self.assertIsNone(self.draft)
            self.assertEqual(cmd["semanticVersion"], "0.8.1")
            self.draft = {"id": cmd["versionId"], "semantic_version": cmd["semanticVersion"],
                          "edit_revision": 1, "note": cmd["note"], "contents": []}
            return self.draft
        self.assertEqual(cmd["versionId"], self.draft["id"])
        self.assertEqual(cmd["expectedRevision"], self.draft["edit_revision"])
        if op == "replace-contents":
            self.assertEqual((cmd["type"], cmd["schemaId"]), ("version", "template-schema"))
            self.contents = cmd["contents"]
            self.draft.update(edit_revision=2, schema_id=cmd["schemaId"],
                              contents=[{"locale": key} for key in self.contents])
            return self.draft
        self.assertEqual((op, cmd["channel"]), ("publish-dev", "default"))
        self.assertTrue(cmd["requestId"])
        self.request_ids.append(cmd["requestId"])
        if not self.stale_delivery:
            self.last_live = self.live.copy()  # The old publication can remain cached for one read.
            self.live.update(publicationId="after", versionId=cmd["versionId"], version="0.8.1",
                             content={k: json.loads(v) for k, v in self.contents.items()})
        return {"id": "after"}

    def test_plan_publish_and_repeat(self):
        self.assertEqual(self.run_sync("plan"), 0)
        self.assertEqual(self.commands, [])
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(self.commands, ["create-version", "replace-contents", "publish-dev"])
        self.assertEqual(set(self.contents), {"en", "zh-CN", "fr"})
        for locale in ("zh-CN", "en"):
            custom, new = self.live["content"][locale]["templates"]
            self.assertEqual(custom, {"id": "custom", "name": locale})
            self.assertEqual(new["id"], "night")
            self.assertFalse(new["isVisible"])
        self.assertEqual(self.live["content"]["fr"]["templates"], [{"id": "custom", "name": "fr"}])

    def test_use_only_delivered_locales_on_a_single_language_channel(self):
        self.live["content"] = {"zh-CN": self.live["content"]["zh-CN"]}
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(set(self.contents), {"zh-CN"})
        self.assertEqual(self.live["content"]["zh-CN"]["templates"][-1]["id"], "night")
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(self.commands.count("publish-dev"), 1)

    def test_do_not_silently_plan_without_a_supported_page(self):
        self.live["content"] = {"fr": self.live["content"]["fr"]}
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync("plan")
        self.assertEqual(self.commands, [])

    def test_preserve_visibility_on_existing_cards(self):
        for locale in ("en", "zh-CN"):
            cards = self.live["content"][locale]["templates"]
            cards.append({"id": "night", "name": "Editorial title"})
        self.live["content"]["zh-CN"]["templates"][-1]["isVisible"] = False
        self.assertEqual(self.run_sync(), 0)
        self.assertNotIn("isVisible", self.live["content"]["en"]["templates"][-1])
        self.assertIs(self.live["content"]["zh-CN"]["templates"][-1]["isVisible"], False)
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(self.commands.count("publish-dev"), 1)

    def test_do_not_overtake_another_version_on_the_same_channel(self):
        other = {"id": "theirs", "version_id": "other", "created_by": "actor", "version_revision": 2}
        self.prior = [{"id": "before", "version_id": "current", "delivery_status": "succeeded"}, other]
        for status in ("preparing", "pending", "delivering"):
            other["delivery_status"] = status
            with self.subTest(status=status), self.assertRaises(prism.PrismWarpError):
                self.run_sync()
        self.assertNotIn("publish-dev", self.commands)
        other["delivery_status"] = "failed"
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(self.commands.count("publish-dev"), 1)

    def test_lost_responses_resume_without_repeating_writes(self):
        for op in ("create-version", "replace-contents", "publish-dev"):
            self.lose_reply = op
            with self.assertRaisesRegex(prism.PrismWarpError, "lost reply"):
                self.run_sync()
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(self.commands, ["create-version", "replace-contents", "publish-dev"])

    def test_refuse_wrong_channel_and_stale_head(self):
        self.live["environment"] = "prod"
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync()
        self.assertEqual(self.commands, [])
        self.live["environment"] = "dev"
        self.changed_head = True
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync()
        self.assertNotIn("publish-dev", self.commands)

    def test_never_publish_drifted_content(self):
        self.lose_reply = "replace-contents"
        with self.assertRaisesRegex(prism.PrismWarpError, "lost reply"):
            self.run_sync()
        self.contents["en"] = "{}"
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync()
        self.assertNotIn("publish-dev", self.commands)

    def test_only_retry_the_same_actor_and_request_after_a_pending_delivery(self):
        self.stale_delivery = True
        self.lose_reply = "publish-dev"
        with self.assertRaisesRegex(prism.PrismWarpError, "lost reply"):
            self.run_sync()
        self.prior = [{"id": "ours", "version_id": self.draft["id"], "created_by": "someone-else",
                       "version_revision": 2, "delivery_status": "pending"}]
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync()
        self.assertEqual(len(self.request_ids), 1)
        self.prior[0]["created_by"] = "actor"
        self.stale_delivery = False
        self.assertEqual(self.run_sync(), 0)
        self.assertEqual(len(self.request_ids), 2)
        self.assertEqual(self.request_ids[0], self.request_ids[1])

    def test_protect_a_draft_for_a_different_plan(self):
        self.lose_reply = "create-version"
        with self.assertRaisesRegex(prism.PrismWarpError, "lost reply"):
            self.run_sync()
        self.manifest["templates"][0]["card"]["name"] = "changed"
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync()
        self.assertEqual(self.commands, ["create-version"])

    def test_do_not_plan_writes_over_an_invalid_page(self):
        self.live["content"]["en"]["templates"] = [{"missing": "id"}]
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync()
        self.assertEqual(self.commands, [])

    def test_no_success_without_channel_readback(self):
        self.stale_delivery = True
        with self.assertRaises(prism.PrismWarpError):
            self.run_sync()
        self.assertEqual(self.commands.count("publish-dev"), 1)


if __name__ == "__main__":
    unittest.main()
