#!/usr/bin/env python3
"""Plan or publish staged templates into the preview catalog.

Design goals:
- Idempotent & editorial-safe: preserves manual Prism card order, `isVisible`,
  CMS-only cards, custom cover/preview media URLs, and SEO copy.
- Safe by default: newly synced Git templates default to `isVisible: false`
  so editors can review new templates before promotion.
- Production releases require a separate manual step.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import re
import sys
import time
import uuid
from pathlib import Path
from typing import Any

from prism_dev_warp import PrismDevWarpClient, PrismWarpConfig, PrismWarpError

DISPLAY_NAME = json.loads((Path(__file__).resolve().parents[1] / "shared/brand.json").read_text(encoding="utf-8"))["brand"]["displayName"]
PAGE_ID = "templates.opentv"


def template_locales(content: dict[str, Any]) -> tuple[str, ...]:
    # Only update delivered pages with a matching translation. Some previews are zh-CN only.
    locales = tuple(key for key in content if key in {"zh-CN", "en", "en-US"})
    if not locales:
        raise PrismWarpError("No supported template page on the preview channel")
    return locales


def _extract_localized(card: dict[str, Any], locale: str) -> dict[str, Any]:
    i18n = card.get("i18n")
    if isinstance(i18n, dict):
        exact = i18n.get(locale)
        if isinstance(exact, dict):
            return exact
        base = locale.split("-")[0].lower()
        for k, v in i18n.items():
            if isinstance(v, dict) and k.lower().startswith(f"{base}-"):
                return v
    return {}


def _build_git_card_for_locale(
    entry: dict[str, Any],
    locale: str,
    existing: dict[str, Any] | None,
) -> dict[str, Any]:
    raw = entry["card"]
    bundle = entry.get("bundle") or {}
    loc = _extract_localized(raw, locale)

    nodes = raw.get("nodes") if isinstance(raw.get("nodes"), list) else []
    edges = raw.get("edges") if isinstance(raw.get("edges"), list) else []

    merged: dict[str, Any] = copy.deepcopy(existing) if isinstance(existing, dict) else {}

    # Preserve editorial fields if already customized in Prism; fill sensible defaults for new cards
    is_new = existing is None
    merged["id"] = entry["id"]
    merged["source"] = "git"
    # An omitted flag on an existing card means visible to the Studio catalog.
    if is_new:
        merged["isVisible"] = False

    def set_if_missing_or_empty(key: str, value: Any) -> None:
        if value is None or value == "":
            return
        if is_new or not merged.get(key):
            merged[key] = value

    set_if_missing_or_empty("name", loc.get("name") or raw.get("name") or entry["id"])
    set_if_missing_or_empty("summary", loc.get("description") or raw.get("description") or "")
    set_if_missing_or_empty("badge", loc.get("badge") or raw.get("badge"))
    set_if_missing_or_empty("coverImageUrl", raw.get("coverImageUrl"))
    set_if_missing_or_empty("previewVideoUrl", raw.get("previewVideoUrl"))

    # Git-owned technical metadata stays synced on every deploy
    merged["category"] = raw.get("category") or "short-drama"
    if raw.get("kind"):
        merged["kind"] = raw["kind"]
    merged["aspectRatio"] = raw.get("aspectRatio") or "9:16"
    merged["author"] = raw.get("author") or DISPLAY_NAME
    if raw.get("estCost"):
        merged["estCost"] = raw["estCost"]
    merged["nodeCount"] = int(raw.get("nodeCount") or len(nodes))
    merged["canvasCount"] = int(raw.get("canvasCount") or 1)
    tags = loc.get("tags") or raw.get("tags") or []
    if isinstance(tags, list):
        merged["tags"] = [str(t) for t in tags if str(t).strip()]
    if raw.get("posterGradient"):
        merged["posterGradient"] = raw["posterGradient"]
    if raw.get("posterAccent"):
        merged["posterAccent"] = raw["posterAccent"]
    if loc.get("posterTag") or raw.get("posterTag"):
        merged["posterTag"] = loc.get("posterTag") or raw.get("posterTag")
    if isinstance(raw.get("creationPrompt"), str):
        prompt = raw["creationPrompt"].strip()[:8000]
        if prompt:
            merged["creationPrompt"] = prompt
    set_if_missing_or_empty("durationLabel", raw.get("durationLabel"))
    set_if_missing_or_empty("episodesLabel", raw.get("episodesLabel"))
    set_if_missing_or_empty("sourceUrl", raw.get("sourceUrl"))
    if isinstance(raw.get("models"), list):
        models = [str(m).strip() for m in raw["models"] if isinstance(m, str) and m.strip()]
        if models:
            merged["models"] = models
    if isinstance(raw.get("beats"), list) and raw["beats"]:
        if is_new or not merged.get("beats"):
            merged["beats"] = copy.deepcopy(raw["beats"])
    if raw.get("workflowMode") in ("canvas", "agent-remix"):
        merged["workflowMode"] = raw["workflowMode"]
    if isinstance(raw.get("featured"), bool) and (is_new or "featured" not in merged):
        merged["featured"] = raw["featured"]

    if bundle.get("sha256"):
        merged["bundleUrl"] = bundle["url"]
        merged["bundleSha256"] = bundle["sha256"]
        merged["bundleBytes"] = int(bundle["bytes"])
    else:
        merged.pop("bundleUrl", None)
        merged.pop("bundleSha256", None)
        merged.pop("bundleBytes", None)

    if nodes:
        merged["workflow"] = {"nodes": nodes, "edges": edges}

    if raw.get("createdAt") and not merged.get("createdAt"):
        merged["createdAt"] = raw["createdAt"]
    if raw.get("updatedAt"):
        merged["updatedAt"] = raw["updatedAt"]

    return merged


def merge_editorial_content(
    current_content: dict[str, Any],
    manifest: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Merge staged manifest entries into existing Prism editorial content."""
    next_content: dict[str, Any] = copy.deepcopy(current_content) if isinstance(current_content, dict) else {}
    entries: list[dict[str, Any]] = manifest.get("templates", [])
    withdrawn_ids = set(manifest.get("withdrawn", []))

    summary: dict[str, Any] = {
        "locales": {},
        "totalChanged": 0,
    }

    for locale in template_locales(next_content):
        page = next_content.get(locale)
        if not isinstance(page, dict):
            page = {"pageId": PAGE_ID, "templates": []}
        page["pageId"] = PAGE_ID
        existing_list = page.get("templates")
        if not isinstance(existing_list, list):
            existing_list = []

        existing_by_id: dict[str, dict[str, Any]] = {}
        for item in existing_list:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                existing_by_id[item["id"]] = item

        git_by_id = {e["id"]: e for e in entries}
        result_list: list[dict[str, Any]] = []
        seen: set[str] = set()
        added: list[str] = []
        updated: list[str] = []
        unchanged: list[str] = []
        removed: list[str] = []
        preserved_cms_only: list[str] = []

        # 1. Preserve existing order for cards still present or CMS-only
        for item in existing_list:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                continue
            tid = item["id"]
            if tid in git_by_id:
                new_card = _build_git_card_for_locale(git_by_id[tid], locale, item)
                result_list.append(new_card)
                seen.add(tid)
                if new_card != item:
                    updated.append(tid)
                else:
                    unchanged.append(tid)
            elif tid in withdrawn_ids and item.get("source") == "git":
                removed.append(tid)
            else:
                result_list.append(copy.deepcopy(item))
                seen.add(tid)
                preserved_cms_only.append(tid)

        # 2. Append brand-new Git templates (default isVisible: false)
        for entry in entries:
            tid = entry["id"]
            if tid in seen:
                continue
            new_card = _build_git_card_for_locale(entry, locale, None)
            result_list.append(new_card)
            seen.add(tid)
            added.append(tid)

        page["templates"] = result_list
        next_content[locale] = page
        changed_count = len(added) + len(updated) + len(removed)
        summary["totalChanged"] += changed_count
        summary["locales"][locale] = {
            "added": added,
            "updated": updated,
            "unchanged": unchanged,
            "removed": removed,
            "preservedCmsOnly": preserved_cms_only,
        }

    return next_content, summary


def verify_dev_channel_readback(
    channel_doc: dict[str, Any],
    manifest: dict[str, Any],
    *,
    resource_id: str,
    expected_publication_id: str | None = None,
) -> str:
    pub_id = channel_doc.get("publicationId")
    if not isinstance(pub_id, str) or not pub_id.strip():
        raise PrismWarpError("preview catalog readback is missing a non-empty publicationId")
    if expected_publication_id and pub_id != expected_publication_id:
        raise PrismWarpError(
            f"preview catalog readback publicationId mismatch: got {pub_id}, expected {expected_publication_id}"
        )
    if channel_doc.get("resourceId") and channel_doc.get("resourceId") != resource_id:
        raise PrismWarpError(
            f"preview catalog readback resourceId mismatch: got {channel_doc.get('resourceId')}, expected {resource_id}"
        )
    content = channel_doc.get("content")
    if not isinstance(content, dict) or not content:
        raise PrismWarpError("preview catalog readback is missing content map")

    expected_ids = {
        str(entry["id"])
        for entry in manifest.get("templates", [])
        if isinstance(entry, dict) and entry.get("id")
    }
    for locale in template_locales(content):
        page = content.get(locale)
        if not isinstance(page, dict) or page.get("pageId") != PAGE_ID:
            raise PrismWarpError(f"preview catalog readback missing page {PAGE_ID} for locale {locale}")
        cards = page.get("templates")
        if not isinstance(cards, list):
            raise PrismWarpError(f"preview catalog readback templates for locale {locale} is not a list")
        present_ids = {str(c.get("id")) for c in cards if isinstance(c, dict) and c.get("id")}
        missing_ids = sorted(expected_ids - present_ids)
        if missing_ids:
            raise PrismWarpError(
                f"preview catalog readback for locale {locale} is missing synced templates: {missing_ids}"
            )
    return pub_id


def check(condition: Any, message: str) -> None:
    if not condition:
        raise PrismWarpError(message)


def preview_heads(client: PrismDevWarpClient, channel: dict[str, Any]) -> dict[str, Any]:
    """Only merge against a delivered, matching dev/default snapshot."""
    cfg = client.config
    check(channel.get("resourceId") == cfg.resource_id and channel.get("environment") == "dev"
          and channel.get("channel") == "default", "Unexpected preview channel")
    check(all(channel.get(k) for k in ("publicationId", "versionId", "schemaId")), "Incomplete preview channel")
    resource = client.query_editorial("resource")
    info = resource.get("resource") or {}
    check(info.get("id") == cfg.resource_id and info.get("workspace_id") == cfg.workspace_id,
          "Preview resource or workspace mismatch")
    heads = {h["environment"]: h for h in resource["heads"] if h.get("channel", "default") == "default"}
    dev = heads.get("dev", {})
    check(dev.get("current_publication_id") == channel["publicationId"]
          and dev.get("version_id") == channel["versionId"] and dev.get("schema_id") == channel["schemaId"]
          and dev.get("delivery_status") == "succeeded", "Preview head and delivered channel disagree")
    return heads


def publish_preview(
    client: PrismDevWarpClient, base: dict[str, Any], pages: dict[str, Any],
    commit: str, message: str, actor: str | None,
) -> dict[str, Any]:
    """Stage a fresh version. A rerun can resume only the same commit, base and content."""
    heads = preview_heads(client, base)
    current = base.get("version")
    check(isinstance(current, str) and re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", current),
          "Expected a semantic preview version")
    prefix, patch = current.rsplit(".", 1)
    version = f"{prefix}.{int(patch) + 1}"
    schema = base["schemaId"]
    plan = json.dumps([schema, pages], sort_keys=True, separators=(",", ":")).encode()
    note = json.dumps({"base": base["publicationId"], "commit": commit, "message": message,
                       "sha256": hashlib.sha256(plan).hexdigest()}, sort_keys=True)
    key = f"opentv/{client.config.resource_id}/dev/default/{commit}"
    version_id = "ver_" + uuid.uuid5(uuid.NAMESPACE_URL, key).hex

    def draft() -> dict[str, Any] | None:
        rows = client.query_editorial("version", id=version_id)["items"]
        if not rows:
            return None
        check(len(rows) == 1 and rows[0]["id"] == version_id and rows[0].get("note") == note
              and rows[0]["semantic_version"] == version, "Existing version belongs to a different preview plan")
        return rows[0]

    row = draft()
    if row is None:
        created = client.command(
            "create-version", version_id, semanticVersion=version, note=note,
            sourcePublicationId=heads.get("prod", {}).get("current_publication_id"),
        )
        check(created.get("id") == version_id and created.get("edit_revision") == 1, "Unexpected version creation")
        row = draft()
    if row and row.get("edit_revision") == 1:
        saved = client.command(
            "replace-contents", version_id, type="version", expectedRevision=1, schemaId=schema,
            contents={k: json.dumps(v, ensure_ascii=False) for k, v in pages.items()},
        )
        check(saved.get("id") == version_id and saved.get("edit_revision") == 2, "Unexpected save revision")
        row = draft()

    check(row and row.get("edit_revision") == 2 and row.get("schema_id") == schema
          and {item["locale"] for item in row["contents"]} == set(pages), "Unexpected draft revision, schema or locales")
    for locale, page in pages.items():
        stored = client.query_editorial("content", id=version_id, type="version", locale=locale)["content"]
        check(stored and json.loads(stored["content"]) == page, f"Preview draft mismatch for {locale}")

    # Publication receipts are scoped to the actor. Don't duplicate another actor's pending delivery.
    prior = client.query_editorial("publications", versionId=version_id, environment="dev", channel="default")["items"]
    if prior:
        check(len(prior) == 1 and actor and prior[0].get("created_by") == actor
              and prior[0].get("version_revision") == 2
              and prior[0].get("delivery_status") in {"preparing", "pending", "delivering", "failed"},
              "Inspect the existing publication before retrying")
    # A different draft can be in flight while the previous head is still current.
    channel = client.query_editorial("publications", environment="dev", channel="default")["items"]
    for publication in channel:
        if publication.get("delivery_status") in {"preparing", "pending", "delivering"}:
            check(prior and prior[0].get("id") and publication.get("id") == prior[0]["id"],
                  "Another publication is in flight on dev/default")
    preview_heads(client, base)
    result = client.command(
        "publish-dev", version_id, channel="default", expectedRevision=2,
        requestId=str(uuid.uuid5(uuid.NAMESPACE_URL, version_id + "/dev/default")),
    )
    check(result.get("id"), "Publish omitted the publication ID")
    # Only poll the read endpoint while the previous delivery is still visible.
    live = client.get_dev_channel_main()
    for delay in (1, 2, 4, 8):
        if live.get("publicationId") != base["publicationId"]:
            break
        time.sleep(delay)
        live = client.get_dev_channel_main()
    dev = preview_heads(client, live)["dev"]
    check(live["publicationId"] == result["id"] and live["versionId"] == version_id
          and live.get("version") == version and dev.get("version_revision") == 2
          and live["schemaId"] == schema and live.get("content") == pages, "Published preview does not match the plan")
    return live


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=f"Plan or publish staged {DISPLAY_NAME} templates to preview catalog")
    parser.add_argument("--staged-dir", required=True, help="Directory produced by template-publication.ts --stage-prism")
    parser.add_argument("--mode", choices=("plan", "publish"), default="plan")
    parser.add_argument("--commit-message", default="", help="Optional Prism editorial commit message")
    args = parser.parse_args(argv)

    staged_dir = Path(args.staged_dir).resolve()
    manifest_path = staged_dir / "opentv-templates.json"
    if not manifest_path.is_file():
        print(f"ERROR: Missing staged manifest: {manifest_path}", file=sys.stderr)
        return 1

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    config = PrismWarpConfig.from_env()
    client = PrismDevWarpClient(config)

    whoami = client.whoami()
    permitted = whoami.get("resourceIds")
    check(whoami.get("workspaceId") in (None, config.workspace_id)
          and (permitted is None or isinstance(permitted, list) and config.resource_id in permitted),
          "Token does not match preview workspace or resource")
    print("Authenticated Prism preview client")

    base = client.get_dev_channel_main()
    preview_heads(client, base)
    pages = base.get("content")
    check(isinstance(pages, dict) and pages, "Missing preview content")
    for page in pages.values():
        check(isinstance(page, dict) and page.get("pageId") == PAGE_ID and isinstance(page.get("templates"), list)
              and all(isinstance(t, dict) and isinstance(t.get("id"), str) and t["id"] for t in page["templates"]),
              "Refusing to replace a malformed template page")
    next_content, summary = merge_editorial_content(pages, manifest)
    print(json.dumps({"mode": args.mode, "commit": manifest.get("commit"), **summary}, indent=2, ensure_ascii=False))
    if args.mode == "plan":
        print("Plan complete (no changes published).")
        return 0

    if summary["totalChanged"]:
        commit = manifest.get("commit")
        check(isinstance(commit, str) and commit.strip(), "Missing staged commit")
        message = args.commit_message.strip() or f"sync opentv templates ({commit[:8]})"
        base = publish_preview(client, base, next_content, commit, message, whoami.get("id"))
    else:
        print("No editorial differences detected; skipping Prism dev publish.")

    pub_id = verify_dev_channel_readback(base, manifest, resource_id=config.resource_id)
    print(f"Verified preview catalog readback (publicationId={pub_id})")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except PrismWarpError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
