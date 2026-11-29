"""Unit tests for Android compatibility shims, Sudachi bridge, Gemini REST fallback, and llama.cpp overrides."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx
from PIL import Image
import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app import llamacpp_manager, llm, tokenizer
from app.main import app
from app.pydantic_compat import model_to_dict
from app.services import manga_ocr_service


class _FakeJavaToken:
    """Mimics Chaquopy's Java SudachiToken bean getter style."""

    def __init__(
        self,
        surface: str,
        dictionary_form: str,
        normalized_form: str,
        reading_form: str,
        pos0: str,
        pos1: str,
        begin: int,
        end: int,
    ) -> None:
        self._surface = surface
        self._dictionary_form = dictionary_form
        self._normalized_form = normalized_form
        self._reading_form = reading_form
        self._pos0 = pos0
        self._pos1 = pos1
        self._begin = begin
        self._end = end

    def getSurface(self) -> str:
        return self._surface

    def getDictionaryForm(self) -> str:
        return self._dictionary_form

    def getNormalizedForm(self) -> str:
        return self._normalized_form

    def getReadingForm(self) -> str:
        return self._reading_form

    def getPos0(self) -> str:
        return self._pos0

    def getPos1(self) -> str:
        return self._pos1

    def getBegin(self) -> int:
        return self._begin

    def getEnd(self) -> int:
        return self._end


class _FakeSudachiBridge:
    """Tiny deterministic SudachiBridge double for testing _JavaSudachiTokenizer."""

    _LEXICON: dict[str, list[tuple[str, str, str, str, str, str]]] = {
        "食べた": [
            ("食べ", "食べる", "食べる", "タベ", "動詞", "一般"),
            ("た", "た", "た", "タ", "助動詞", "*"),
        ],
        "食べる": [
            ("食べる", "食べる", "食べる", "タベル", "動詞", "一般"),
        ],
        "猫が走る。": [
            ("猫", "猫", "猫", "ネコ", "名詞", "普通名詞"),
            ("が", "が", "が", "ガ", "助詞", "格助詞"),
            ("走る", "走る", "走る", "ハシル", "動詞", "一般"),
            ("。", "。", "。", "。", "補助記号", "句点"),
        ],
        "猫": [
            ("猫", "猫", "猫", "ネコ", "名詞", "普通名詞"),
        ],
        "走る": [
            ("走る", "走る", "走る", "ハシル", "動詞", "一般"),
        ],
        "が": [
            ("が", "が", "が", "ガ", "助詞", "格助詞"),
        ],
        "。": [
            ("。", "。", "。", "。", "補助記号", "句点"),
        ],
    }

    def tokenize(self, text: str) -> list[_FakeJavaToken]:
        specs = self._LEXICON.get(text)
        if specs is None:
            return [_FakeJavaToken(text, text, text, text, "名詞", "普通名詞", 0, len(text))]
        out: list[_FakeJavaToken] = []
        cursor = 0
        for surf, lemma, norm, reading, pos0, pos1 in specs:
            end = cursor + len(surf)
            out.append(_FakeJavaToken(surf, lemma, norm, reading, pos0, pos1, cursor, end))
            cursor = end
        return out


def test_java_sudachi_bridge_tokenizer_roundtrip() -> None:
    bridge = _FakeSudachiBridge()
    wrapped = tokenizer._JavaSudachiTokenizer(bridge)
    tokenizer.set_custom_tokenizer(wrapped)
    try:
        plain_tokens = tokenizer.tokenize_plain_text("猫が走る。")
        surfaces = [t["surface"] for t in plain_tokens]
        assert surfaces == ["猫", "が", "走る", "。"]
        assert plain_tokens[0]["reading"] == "ねこ"
        assert plain_tokens[0]["clickable"] is True
        assert plain_tokens[3]["clickable"] is False

        html_out, sentences, total_chars = tokenizer.tokenize_chapter_html("<p>猫が走る。</p>", 0)
        assert len(sentences) == 1
        assert sentences[0]["text"] == "猫が走る。"
        assert total_chars == 5
        assert 'data-lemma="走る"' in html_out

        assert tokenizer.lemmatize_single_word("食べた") == "食べる"
        assert tokenizer.chunk_into_bunsetsu("猫が走る。") == ["猫が", "走る。"]

        quiz = tokenizer.extract_particle_quiz("猫が走る。")
        assert quiz is not None
        assert quiz["correct"] == "が"
        assert quiz["blanked_sentence"] == "猫＿＿走る。"
    finally:
        tokenizer.reset_tokenizer()


def test_java_sudachi_arraylist_and_json_bridge() -> None:
    class _NonIterableArrayList:
        def __init__(self, items: list[_FakeJavaToken]) -> None:
            self._items = items

        def size(self) -> int:
            return len(self._items)

        def get(self, idx: int) -> _FakeJavaToken:
            return self._items[idx]

    class _ArrayListBridge(_FakeSudachiBridge):
        def tokenize(self, text: str) -> _NonIterableArrayList:  # type: ignore[override]
            return _NonIterableArrayList(super().tokenize(text))

    class _JsonBridge:
        def tokenizeJson(self, text: str) -> str:
            rows = [
                [
                    t.getSurface(),
                    t.getDictionaryForm(),
                    t.getNormalizedForm(),
                    t.getReadingForm(),
                    t.getPos0(),
                    t.getPos1(),
                    t.getBegin(),
                    t.getEnd(),
                ]
                for t in _FakeSudachiBridge().tokenize(text)
            ]
            return json.dumps(rows, ensure_ascii=False)

    for bridge in (_ArrayListBridge(), _JsonBridge()):
        tokenizer.set_custom_tokenizer(tokenizer._JavaSudachiTokenizer(bridge))
        try:
            tokens = tokenizer.tokenize_plain_text("猫が走る。")
            assert [t["surface"] for t in tokens] == ["猫", "が", "走る", "。"]
            assert tokens[2]["lemma"] == "走る"
            assert tokens[2]["reading"] == "はしる"
        finally:
            tokenizer.reset_tokenizer()


def test_gemini_rest_fallback_without_genai_sdk(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, Any] = {}

    class _FakeResponse:
        status_code = 200

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return {
                "candidates": [
                    {
                        "content": {
                            "parts": [{"text": '{"summary": "テスト"}'}],
                        }
                    }
                ]
            }

    class _FakeAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> _FakeAsyncClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def post(self, url: str, json: dict[str, Any], headers: dict[str, str]) -> _FakeResponse:
            captured["url"] = url
            captured["json"] = json
            captured["headers"] = headers
            return _FakeResponse()

    monkeypatch.setattr(llm, "genai", None)
    monkeypatch.setattr(llm, "types", None)
    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)

    result = asyncio.run(
        llm._gemini_chat(
            api_key="test-key-123",
            model="gemini-2.5-flash",
            system_prompt="You are a tutor.",
            messages=[{"role": "user", "content": "Explain 猫"}],
            expect_json=True,
        )
    )
    assert result == '{"summary": "テスト"}'
    assert captured["url"] == (
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
    )
    assert captured["headers"]["x-goog-api-key"] == "test-key-123"
    assert captured["json"]["generationConfig"]["responseMimeType"] == "application/json"
    assert captured["json"]["contents"] == [
        {"role": "user", "parts": [{"text": "Explain 猫"}]}
    ]


def test_gemini_rest_fallback_raises_on_empty_candidates(monkeypatch: pytest.MonkeyPatch) -> None:
    class _EmptyResponse:
        status_code = 200

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, Any]:
            return {"candidates": []}

    class _FakeAsyncClient:
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            pass

        async def __aenter__(self) -> _FakeAsyncClient:
            return self

        async def __aexit__(self, *args: Any) -> None:
            return None

        async def post(self, *args: Any, **kwargs: Any) -> _EmptyResponse:
            return _EmptyResponse()

    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)
    with pytest.raises(llm.LLMUnavailableError):
        asyncio.run(
            llm._gemini_rest_chat(
                api_key="test-key",
                model="gemini-2.5-flash",
                system_prompt="sys",
                messages=[{"role": "user", "content": "hi"}],
            )
        )


def test_llamacpp_android_env_overrides(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_bin = tmp_path / "libllama_server.so"
    fake_bin.write_text("#!/bin/sh\n", encoding="utf-8")
    models_dir = tmp_path / "models"
    models_dir.mkdir()
    gguf_file = models_dir / "qwen-test.gguf"
    gguf_file.write_bytes(b"GGUF")

    monkeypatch.setenv("SHIORI_LLAMA_SERVER_BIN", str(fake_bin))
    monkeypatch.setenv("SHIORI_MODELS_DIR", str(models_dir))
    monkeypatch.setenv("SHIORI_LLAMA_NGL", "0")
    monkeypatch.setenv("SHIORI_LLAMA_THREADS", "6")
    monkeypatch.setenv("SHIORI_LLAMA_CTX", "2048")

    assert llamacpp_manager.find_llama_server_binary() == fake_bin
    assert llamacpp_manager.default_models_dirs()[0] == models_dir
    assert llamacpp_manager.resolve_model_path("") == gguf_file

    spawned_cmds: list[list[str]] = []

    class _DummyProc:
        returncode = None

        def poll(self) -> int | None:
            return None

    def _fake_popen(cmd: list[str], **kwargs: Any) -> _DummyProc:
        spawned_cmds.append(cmd)
        return _DummyProc()

    monkeypatch.setattr(llamacpp_manager, "is_port_open", lambda h, p: False)
    monkeypatch.setattr(llamacpp_manager.subprocess, "Popen", _fake_popen)

    mgr = llamacpp_manager.ManagedLlamaServer(
        settings={"llm_provider": "llamacpp", "llamacpp_autostart": "true"},
        log_path=tmp_path / "llama.log",
    )
    ok, err = mgr.launch()
    assert ok is True
    assert err == ""
    assert spawned_cmds
    cmd = spawned_cmds[0]
    assert cmd[0] == str(fake_bin)
    assert "-c" in cmd and cmd[cmd.index("-c") + 1] == "2048"
    assert "-ngl" in cmd and cmd[cmd.index("-ngl") + 1] == "0"
    assert "-t" in cmd and cmd[cmd.index("-t") + 1] == "6"


def test_pydantic_compat_v2_and_v1_stub() -> None:
    class _V2Model(BaseModel):
        a: int
        b: str | None = None

    class _V1Stub:
        def dict(self, exclude_none: bool = False) -> dict[str, Any]:
            data = {"a": 1, "b": None}
            if exclude_none:
                return {k: v for k, v in data.items() if v is not None}
            return data

    assert model_to_dict(_V2Model(a=7), exclude_none=True) == {"a": 7}
    assert model_to_dict(_V1Stub(), exclude_none=True) == {"a": 1}
    assert model_to_dict(_V1Stub(), exclude_none=False) == {"a": 1, "b": None}


def test_health_endpoint() -> None:
    with TestClient(app) as client:
        resp = client.get("/api/health")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True}


def test_tokenizer_clamps_out_of_bounds_and_non_bmp() -> None:
    class _OutOfBoundsBridge:
        def tokenizeJson(self, text: str) -> str:
            # Simulate a non-BMP character or slightly shifted UTF-16 offset past len(text)
            rows = [
                [text, text, text, text, "名詞", "普通名詞", 0, len(text) + 3],
            ]
            return json.dumps(rows, ensure_ascii=False)

    tokenizer.set_custom_tokenizer(tokenizer._JavaSudachiTokenizer(_OutOfBoundsBridge()))
    try:
        html_out, sentences, total_chars = tokenizer.tokenize_chapter_html("<p>あ𠮟い。</p>", 0)
        assert len(sentences) == 1
        assert sentences[0]["text"] == "あ𠮟い。"
        assert total_chars == 4
        assert "あ𠮟い。" in html_out
    finally:
        tokenizer.reset_tokenizer()


def test_android_mlkit_manga_ocr_bridge(monkeypatch: pytest.MonkeyPatch) -> None:
    import io

    img = Image.new("RGB", (200, 300), color="white")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    img_bytes = buf.getvalue()

    class _FakeMlKitBridge:
        def recognizePageJson(self, image_path: str) -> str:
            assert Path(image_path).is_file()
            return json.dumps(
                {
                    "img_width": 200,
                    "img_height": 300,
                    "blocks": [
                        {"box": [20, 30, 80, 180], "vertical": True, "lines": ["猫が走る。"]},
                    ],
                },
                ensure_ascii=False,
            )

        def recognizeCropText(self, image_path: str) -> str:
            assert Path(image_path).is_file()
            return "猫が走る。"

    class _FakeTok:
        def tokenize(self, text: str) -> list[Any]:
            return [
                {
                    "surface": "猫が走る。",
                    "dictionary_form": "猫が走る。",
                    "normalized_form": "猫が走る。",
                    "reading_form": "ネコガハシル",
                    "pos0": "名詞",
                    "pos1": "普通名詞",
                    "begin": 0,
                    "end": len(text),
                }
            ]

    monkeypatch.setattr(manga_ocr_service, "_has_python_mokuro", lambda: False)
    manga_ocr_service.set_custom_android_ocr_bridge(_FakeMlKitBridge())
    tokenizer.set_custom_tokenizer(tokenizer._JavaSudachiTokenizer(_FakeTok()))
    try:
        assert manga_ocr_service.is_ocr_available() is True
        page_res = manga_ocr_service.run_page_ocr(img_bytes, page_index=0)
        assert page_res["ocr_available"] is True
        assert page_res["engine"] == "android-mlkit"
        assert len(page_res["blocks"]) == 1
        assert page_res["blocks"][0]["text"] == "猫が走る。"

        crop_res = manga_ocr_service.run_crop_ocr(img_bytes, page_index=0, x=0.1, y=0.1, w=0.4, h=0.4)
        assert crop_res["ocr_available"] is True
        assert crop_res["text"] == "猫が走る。"
        assert len(crop_res["tokens"]) == 1
    finally:
        manga_ocr_service.reset_android_ocr_bridge()
        tokenizer.reset_tokenizer()


def test_ui_highlights_only_theme_and_notes_assets() -> None:
    with TestClient(app) as client:
        put_res = client.put("/api/settings", json={"hide_annotations": "highlights_only"})
        assert put_res.status_code == 200
        assert put_res.json()["hide_annotations"] == "highlights_only"

        idx = client.get("/")
        assert idx.status_code == 200
        assert 'id="btn-cycle-theme-lib"' in idx.text
        assert 'id="btn-toggle-note-composer"' in idx.text

        css_res = client.get("/static/css/app.css")
        assert css_res.status_code == 200
        assert 'html[data-hide-annotations="highlights_only"]' in css_res.text
        assert ".note-card-loc" in css_res.text

        reader_js = client.get("/static/js/reader.js")
        assert reader_js.status_code == 200
        assert "setThemeColor" in reader_js.text
        assert "highlights_only" in reader_js.text

        manga_js = client.get("/static/js/manga.js")
        assert manga_js.status_code == 200
        assert "saveImageBase64" in manga_js.text

        assert 'id="btn-toggle-ai-lib"' in idx.text
        assert 'value="off"' in idx.text
        assert 'id="settings-off-fields"' in idx.text

        main_js = client.get("/static/js/main.js")
        assert main_js.status_code == 200
        assert "btn-toggle-ai-lib" in main_js.text

        lookup_js = client.get("/static/js/lookup.js")
        assert lookup_js.status_code == 200
        assert "battery saver" in lookup_js.text

        off_put = client.put("/api/settings", json={"llm_provider": "off"})
        assert off_put.status_code == 200
        assert off_put.json()["llm_provider"] == "off"

        off_status = client.get("/api/llm/status")
        assert off_status.status_code == 200
        assert off_status.json()["status"] == "off"

        with pytest.raises(llm.LLMConfigError):
            asyncio.run(
                llm.generate_text(
                    settings={"llm_provider": "off"},
                    system_prompt="sys",
                    messages=[{"role": "user", "content": "hi"}],
                )
            )

        client.put("/api/settings", json={"llm_provider": "llamacpp", "hide_annotations": "false"})
