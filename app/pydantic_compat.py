"""Pydantic v1/v2 compatibility helpers (for desktop Pydantic v2 and Android pure-Python v1)."""

from __future__ import annotations

from typing import Any


def model_to_dict(model: Any, *, exclude_none: bool = False) -> dict[str, Any]:
    """Convert a Pydantic v2 or v1 model instance to a plain dict."""
    if hasattr(model, "model_dump"):
        return model.model_dump(exclude_none=exclude_none)
    return model.dict(exclude_none=exclude_none)
