#!/usr/bin/env python3
"""HTTPS client for Prism CMS machine API and dev channels over generic Warp rules.

Uses only the Python standard library so CI runners need zero extra packages.
"""

from __future__ import annotations

import json
import mimetypes
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

API_VERSION = "v1"
REQUIRED_DEV_SCOPES = {"content:read", "content:write", "dev:publish"}
FORBIDDEN_DEV_SCOPES = {"prod:submit", "prod:publish", "admin"}


class PrismWarpError(RuntimeError):
    """Raised when a Warp or Prism API request fails."""


@dataclass(frozen=True)
class PrismWarpConfig:
    prism_token: str
    workspace_id: str
    resource_id: str
    folder: str
    machine_warp_url: str
    machine_warp_token: str
    channels_warp_url: str
    channels_warp_token: str
    dev_channel_url: str

    @classmethod
    def from_env(cls) -> "PrismWarpConfig":
        def require(name: str) -> str:
            val = os.environ.get(name, "").strip()
            if not val:
                raise PrismWarpError(f"Missing required environment variable: {name}")
            return val

        def optional(name: str, default: str) -> str:
            val = (os.environ.get(name) or "").strip()
            return val if val else default

        def require_https_url(name: str) -> str:
            val = require(name)
            parsed = urllib.parse.urlparse(val)
            if parsed.scheme != "https" or not parsed.netloc:
                raise PrismWarpError(f"{name} must be a valid https:// URL")
            return val.rstrip("/")

        resource_id = require("OPENTV_PRISM_RESOURCE_ID")
        return cls(
            prism_token=require("PRISM_TOKEN"),
            workspace_id=require("OPENTV_PRISM_WORKSPACE"),
            resource_id=resource_id,
            folder=optional("OPENTV_PRISM_FOLDER", "opentv-templates"),
            machine_warp_url=require_https_url("OPENTV_PRISM_MACHINE_WARP_URL"),
            machine_warp_token=require("OPENTV_PRISM_MACHINE_WARP_TOKEN"),
            channels_warp_url=require_https_url("OPENTV_PRISM_CHANNELS_WARP_URL"),
            channels_warp_token=require("OPENTV_PRISM_CHANNELS_WARP_TOKEN"),
            dev_channel_url=require_https_url("OPENTV_PRISM_DEV_CHANNEL_URL"),
        )


def _join_warp_path(base_url: str, path: str, query: dict[str, str] | None = None) -> str:
    clean_path = "/" + path.lstrip("/")
    url = f"{base_url.rstrip('/')}{clean_path}"
    if query:
        url = f"{url}?{urllib.parse.urlencode(query)}"
    return url


def _encode_multipart(fields: dict[str, str], file_field: str, filename: str, content: bytes, content_type: str) -> tuple[bytes, str]:
    boundary = f"----OpenTVPrismBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for k, v in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{k}"\r\n\r\n'.encode("utf-8"))
        chunks.append(v.encode("utf-8"))
        chunks.append(b"\r\n")
    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'.encode("utf-8")
    )
    chunks.append(f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"))
    chunks.append(content)
    chunks.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


class PrismDevWarpClient:
    def __init__(self, config: PrismWarpConfig, timeout_sec: int = 30) -> None:
        self.config = config
        self.timeout_sec = timeout_sec

    def _request(
        self,
        url: str,
        *,
        method: str = "GET",
        warp_token: str,
        include_prism_auth: bool = False,
        body: bytes | None = None,
        content_type: str | None = None,
    ) -> tuple[int, bytes]:
        headers = {
            "Accept": "application/json",
            "User-Agent": "opentv-prism-deployer/1.0",
            "X-Warp-Token": warp_token,
        }
        if include_prism_auth:
            headers["Authorization"] = f"Bearer {self.config.prism_token}"
        if content_type:
            headers["Content-Type"] = content_type

        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
                return resp.status, resp.read()
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")[:500]
            # Never leak tokens in exception text
            sanitized = re.sub(r"(prm_|wrp_)[A-Za-z0-9._-]+", r"\1[REDACTED]", err_body)
            raise PrismWarpError(f"HTTP {exc.code} {method} {urllib.parse.urlparse(url).path}: {sanitized}") from None
        except urllib.error.URLError as exc:
            raise PrismWarpError(f"Network error {method} {urllib.parse.urlparse(url).path}: {exc.reason}") from None

    def _request_json(
        self,
        url: str,
        *,
        method: str = "GET",
        warp_token: str,
        include_prism_auth: bool = False,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        status, raw = self._request(
            url,
            method=method,
            warp_token=warp_token,
            include_prism_auth=include_prism_auth,
            body=body,
            content_type="application/json" if body is not None else None,
        )
        try:
            data = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise PrismWarpError(f"Non-JSON response (HTTP {status}) from {urllib.parse.urlparse(url).path}") from exc
        if not isinstance(data, dict):
            raise PrismWarpError(f"Unexpected JSON payload type from {urllib.parse.urlparse(url).path}")
        return data

    def whoami(self) -> dict[str, Any]:
        url = _join_warp_path(self.config.machine_warp_url, f"/api/machine/{API_VERSION}/whoami")
        info = self._request_json(
            url,
            method="GET",
            warp_token=self.config.machine_warp_token,
            include_prism_auth=True,
        )
        raw_scopes = info.get("scopes")
        if raw_scopes is None and isinstance(info.get("token"), dict):
            raw_scopes = info["token"].get("scopes")
        if not isinstance(raw_scopes, list):
            raise PrismWarpError(
                "Refusing to run: Prism whoami response omitted token scopes"
            )
        scopes = {str(s).strip() for s in raw_scopes if str(s).strip()}
        if not scopes:
            raise PrismWarpError(
                "Refusing to run: Prism whoami returned an empty scope list"
            )
        forbidden = scopes & FORBIDDEN_DEV_SCOPES
        if forbidden:
            raise PrismWarpError(
                f"Refusing to run with overly broad PRISM_TOKEN scopes: {sorted(forbidden)}"
            )
        missing = REQUIRED_DEV_SCOPES - scopes
        if missing:
            raise PrismWarpError(
                f"PRISM_TOKEN is missing required dev scopes: {sorted(missing)}"
            )
        return info

    def query_editorial(self, kind: str, **fields: str) -> dict[str, Any]:
        return self._request_json(
            _join_warp_path(
                self.config.machine_warp_url, f"/api/machine/{API_VERSION}/editorial",
                {"resourceId": self.config.resource_id, "kind": kind, **fields},
            ),
            warp_token=self.config.machine_warp_token,
            include_prism_auth=True,
        )

    def command(self, operation: str, version_id: str, **fields: Any) -> dict[str, Any]:
        if operation not in {"create-version", "replace-contents", "publish-dev"}:
            raise PrismWarpError("Unsupported preview operation")
        return self._request_json(
            _join_warp_path(self.config.machine_warp_url, f"/api/machine/{API_VERSION}/editorial"),
            method="POST",
            warp_token=self.config.machine_warp_token,
            include_prism_auth=True,
            payload={**fields, "resourceId": self.config.resource_id, "versionId": version_id, "operation": operation},
        )

    def upload_file(self, file_path: Path, *, folder: str | None = None) -> dict[str, Any]:
        url = _join_warp_path(self.config.machine_warp_url, f"/api/machine/{API_VERSION}/files")
        content = file_path.read_bytes()
        mime_type = mimetypes.guess_type(file_path.name)[0] or "application/octet-stream"
        body, content_type = _encode_multipart(
            fields={
                "workspaceId": self.config.workspace_id,
                "folder": folder or self.config.folder,
            },
            file_field="file",
            filename=file_path.name,
            content=content,
            content_type=mime_type,
        )
        status, raw = self._request(
            url,
            method="POST",
            warp_token=self.config.machine_warp_token,
            include_prism_auth=True,
            body=body,
            content_type=content_type,
        )
        try:
            data = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise PrismWarpError(f"File upload returned non-JSON (HTTP {status})") from exc
        if not isinstance(data, dict):
            raise PrismWarpError("File upload returned unexpected JSON shape")
        return data

    def get_dev_channel_main(self) -> dict[str, Any]:
        parsed = urllib.parse.urlparse(self.config.dev_channel_url)
        url = _join_warp_path(self.config.channels_warp_url, parsed.path)
        return self._request_json(
            url,
            method="GET",
            warp_token=self.config.channels_warp_token,
            include_prism_auth=False,
        )
