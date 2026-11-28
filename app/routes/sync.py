"""Portable cross-device save export, import, and file-sync routes."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Body, HTTPException, Query, Response

from app import db
from app.services import sync_service

router = APIRouter(prefix="/api/sync", tags=["sync"])


@router.get("/status")
def get_sync_status():
    """Return active storage paths, shared save file metadata, and local counts."""
    return sync_service.get_sync_status()


@router.get("/export")
def export_save(include_ocr: bool = Query(default=False)):
    """Download a hash-keyed portable Shiori save file."""
    payload = sync_service.export_save_payload(include_ocr=include_ocr)
    raw = json.dumps(payload, ensure_ascii=False, indent=2)
    return Response(
        content=raw,
        media_type="application/json; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="shiori_save.json"',
            "Cache-Control": "no-store, max-age=0",
        },
    )


@router.post("/import")
def import_save(body: dict[str, Any] = Body(...)):
    """Merge an uploaded portable Shiori save payload into the local database."""
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Expected JSON object.")
    apply_preferences = True
    payload = body
    if "payload" in body and isinstance(body["payload"], dict):
        payload = body["payload"]
        if "apply_preferences" in body:
            apply_preferences = bool(body["apply_preferences"])
    try:
        summary = sync_service.import_save_payload(
            payload, apply_preferences=apply_preferences
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"imported": summary}


@router.post("/sync-now")
def sync_now(body: dict[str, Any] | None = Body(default=None)):
    """Two-way merge with a configured or supplied shared save file path."""
    data = body or {}
    override_path = data.get("path")
    target = sync_service.resolve_sync_file_path(
        str(override_path) if override_path is not None else None
    )
    if target is None:
        raise HTTPException(
            status_code=400,
            detail="No shared save file path configured. Enter a save file path first.",
        )

    settings = db.get_all_settings()
    if data.get("include_ocr") is not None:
        include_ocr = bool(data["include_ocr"])
    else:
        include_ocr = settings.get("sync_include_ocr", "false").strip().lower() == "true"
    apply_prefs = bool(data.get("apply_preferences", True))

    try:
        result = sync_service.sync_with_file(
            target, include_ocr=include_ocr, apply_preferences=apply_prefs
        )
    except (ValueError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid save file: {exc}") from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"Could not access save file: {exc}") from exc
    return result
