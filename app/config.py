"""Application configuration paths and default settings."""

from __future__ import annotations

import os
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
BOOKS_DIR = ROOT_DIR / "books"
MANGA_DIR = ROOT_DIR / "manga"
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "app.db"
JAMDICT_DB_PATH = DATA_DIR / "jamdict.db"
STATIC_DIR = ROOT_DIR / "static"
DEFAULT_SAVE_FILE: Path | None = None

BOOK_ID_PLACEHOLDER = "__BOOK_ID__"


def configure_paths(
    *,
    data_dir: str | Path | None = None,
    books_dir: str | Path | None = None,
    manga_dir: str | Path | None = None,
    jamdict_path: str | Path | None = None,
    save_file: str | Path | None = None,
    static_dir: str | Path | None = None,
) -> None:
    """Configure runtime directories/files from env vars or CLI overrides."""
    global DATA_DIR, DB_PATH, JAMDICT_DB_PATH, BOOKS_DIR, MANGA_DIR, DEFAULT_SAVE_FILE, STATIC_DIR

    env_data = data_dir if data_dir is not None else os.environ.get("SHIORI_DATA_DIR")
    if env_data and str(env_data).strip():
        DATA_DIR = Path(str(env_data).strip()).expanduser()
        DB_PATH = DATA_DIR / "app.db"
        if not os.environ.get("SHIORI_JAMDICT_PATH") and jamdict_path is None:
            candidate = DATA_DIR / "jamdict.db"
            if candidate.exists() or not JAMDICT_DB_PATH.exists():
                JAMDICT_DB_PATH = candidate

    env_jamdict = jamdict_path if jamdict_path is not None else os.environ.get("SHIORI_JAMDICT_PATH")
    if env_jamdict and str(env_jamdict).strip():
        JAMDICT_DB_PATH = Path(str(env_jamdict).strip()).expanduser()

    env_books = books_dir if books_dir is not None else os.environ.get("SHIORI_BOOKS_DIR")
    if env_books and str(env_books).strip():
        BOOKS_DIR = Path(str(env_books).strip()).expanduser()

    env_manga = manga_dir if manga_dir is not None else os.environ.get("SHIORI_MANGA_DIR")
    if env_manga and str(env_manga).strip():
        MANGA_DIR = Path(str(env_manga).strip()).expanduser()

    env_save = save_file if save_file is not None else os.environ.get("SHIORI_SAVE_FILE")
    if env_save is not None:
        cleaned = str(env_save).strip()
        DEFAULT_SAVE_FILE = Path(cleaned).expanduser() if cleaned else None

    env_static = static_dir if static_dir is not None else os.environ.get("SHIORI_STATIC_DIR")
    if env_static and str(env_static).strip():
        STATIC_DIR = Path(str(env_static).strip()).expanduser()


configure_paths()

DEFAULT_SETTINGS: dict[str, str] = {
    "llm_provider": "llamacpp",
    "llamacpp_url": "http://127.0.0.1:8080",
    "llamacpp_model": "",
    "llamacpp_api_key": "",
    "llamacpp_model_path": "",
    "llamacpp_autostart": "true",
    "ollama_url": "http://localhost:11434",
    "ollama_model": "",
    "gemini_api_key": "",
    "gemini_model": "gemini-2.5-flash",
    "reading_mode": "horizontal",
    "furigana_mode": "all",
    "theme": "paper",
    "font_size": "20",
    "quiz_timer_minutes": "15",
    "manga_layout": "spread",
    "manga_spread_offset": "1",
    "manga_ocr_overlay": "hover",
    "hide_annotations": "false",
    "novel_view_mode": "chapter",
    "sync_save_path": "",
    "sync_include_ocr": "false",
}

ALLOWED_SETTING_KEYS = set(DEFAULT_SETTINGS.keys())
