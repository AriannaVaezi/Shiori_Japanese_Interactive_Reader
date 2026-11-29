"""Embedded ASGI server entrypoint invoked from Kotlin/Chaquopy on Android."""

from __future__ import annotations

import os
import threading
from typing import Any

import uvicorn

_SERVER_LOCK = threading.Lock()
_SERVER: uvicorn.Server | None = None
_SERVER_THREAD: threading.Thread | None = None
_ACTIVE_PORT: int = 8765


class _ThreadedUvicornServer(uvicorn.Server):
    """Uvicorn server subclass safe to run on a non-main background thread."""

    def install_signal_handlers(self) -> None:
        return None


def start_server(
    data_dir: str,
    books_dir: str,
    manga_dir: str,
    jamdict_path: str,
    save_file: str = "",
    static_dir: str = "",
    models_dir: str = "",
    llama_server_bin: str = "",
    host: str = "127.0.0.1",
    port: int = 8765,
) -> int:
    """Configure runtime paths and start FastAPI via Uvicorn on a background daemon thread."""
    global _SERVER, _SERVER_THREAD, _ACTIVE_PORT

    with _SERVER_LOCK:
        if _SERVER_THREAD is not None and _SERVER_THREAD.is_alive():
            return _ACTIVE_PORT

        os.environ["SHIORI_DATA_DIR"] = data_dir
        os.environ["SHIORI_BOOKS_DIR"] = books_dir
        os.environ["SHIORI_MANGA_DIR"] = manga_dir
        os.environ["SHIORI_JAMDICT_PATH"] = jamdict_path
        os.environ["SHIORI_SAVE_FILE"] = save_file
        if static_dir:
            os.environ["SHIORI_STATIC_DIR"] = static_dir
        if models_dir:
            os.environ["SHIORI_MODELS_DIR"] = models_dir
        if llama_server_bin:
            os.environ["SHIORI_LLAMA_SERVER_BIN"] = llama_server_bin
        os.environ.setdefault("SHIORI_LLAMA_NGL", "0")
        os.environ.setdefault("SHIORI_LLAMA_THREADS", "4")
        os.environ.setdefault("SHIORI_LLAMA_CTX", "2048")

        from app import config

        config.configure_paths(
            data_dir=data_dir,
            books_dir=books_dir,
            manga_dir=manga_dir,
            jamdict_path=jamdict_path,
            save_file=save_file,
            static_dir=static_dir or None,
        )

        from app.main import app as fastapi_app

        target_port = int(port)
        uv_config = uvicorn.Config(
            fastapi_app,
            host=host,
            port=target_port,
            loop="asyncio",
            http="h11",
            log_level="warning",
        )
        server = _ThreadedUvicornServer(uv_config)
        thread = threading.Thread(target=server.run, name="shiori-uvicorn", daemon=True)
        _SERVER = server
        _SERVER_THREAD = thread
        _ACTIVE_PORT = target_port
        thread.start()
        return _ACTIVE_PORT


def is_running() -> bool:
    """Return True if the embedded Uvicorn background thread is currently alive."""
    with _SERVER_LOCK:
        return _SERVER_THREAD is not None and _SERVER_THREAD.is_alive()


def stop_server() -> None:
    """Signal the embedded Uvicorn server to exit and wait briefly for shutdown."""
    global _SERVER, _SERVER_THREAD
    with _SERVER_LOCK:
        server = _SERVER
        thread = _SERVER_THREAD
        _SERVER = None
        _SERVER_THREAD = None

    if server is not None:
        server.should_exit = True
    if thread is not None and thread.is_alive():
        thread.join(timeout=5.0)
