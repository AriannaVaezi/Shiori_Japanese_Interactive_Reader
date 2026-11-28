"""Portable cross-device save export and timestamp-based merge service."""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app import config, db

SAVE_FORMAT_VERSION = 1

_PORTABLE_PREFERENCE_KEYS = (
    "reading_mode",
    "furigana_mode",
    "theme",
    "font_size",
    "quiz_timer_minutes",
    "manga_layout",
    "manga_spread_offset",
    "manga_ocr_overlay",
    "hide_annotations",
    "novel_view_mode",
)


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _safe_json_loads(raw: Any, default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


def _is_newer(incoming_ts: str | None, local_ts: str | None) -> bool:
    inc_dt = _parse_iso(incoming_ts)
    if inc_dt is None:
        return False
    loc_dt = _parse_iso(local_ts)
    if loc_dt is None:
        return True
    return inc_dt > loc_dt


def _newer_timestamp(ts_a: str | None, ts_b: str | None) -> str:
    if _is_newer(ts_a, ts_b):
        return str(ts_a or "")
    if ts_b:
        return str(ts_b)
    return str(ts_a or db.utc_now_iso())


def resolve_sync_file_path(override_path: str | None = None) -> Path | None:
    """Resolve the active portable save file path from override, env/CLI, or settings."""
    if override_path is not None and str(override_path).strip():
        return Path(str(override_path).strip()).expanduser()
    env_save = os.environ.get("SHIORI_SAVE_FILE", "").strip()
    if env_save:
        return Path(env_save).expanduser()
    if config.DEFAULT_SAVE_FILE is not None:
        return config.DEFAULT_SAVE_FILE
    settings_path = db.get_all_settings().get("sync_save_path", "").strip()
    if settings_path:
        return Path(settings_path).expanduser()
    return None


def export_save_payload(*, include_ocr: bool = False) -> dict[str, Any]:
    """Export all user reading state keyed by book file_hash (without secrets or OS paths)."""
    all_settings = db.get_all_settings()
    preferences = {
        key: all_settings[key]
        for key in _PORTABLE_PREFERENCE_KEYS
        if key in all_settings
    }

    with db.get_conn() as conn:
        book_rows = conn.execute(
            "SELECT id, file_hash, media_type, title, author, chapter_count FROM books ORDER BY id"
        ).fetchall()
        hash_by_book_id = {int(r["id"]): r["file_hash"] for r in book_rows}

        prog_rows = conn.execute("SELECT * FROM reading_progress").fetchall()
        prog_by_book = {int(r["book_id"]): dict(r) for r in prog_rows}

        note_rows = conn.execute(
            "SELECT * FROM reader_notes ORDER BY id"
        ).fetchall()
        notes_by_book: dict[int, list[dict[str, Any]]] = {}
        for nr in note_rows:
            notes_by_book.setdefault(int(nr["book_id"]), []).append(
                {
                    "chapter_index": int(nr["chapter_index"] or 0),
                    "sent_id": nr["sent_id"],
                    "quote_text": nr["quote_text"] or "",
                    "note_text": nr["note_text"] or "",
                    "category": nr["category"] or "quote",
                    "color": nr["color"] or "yellow",
                    "created_at": nr["created_at"],
                    "updated_at": nr["updated_at"],
                }
            )

        thread_rows = conn.execute(
            "SELECT * FROM grammar_threads ORDER BY id"
        ).fetchall()
        threads_by_book: dict[int, list[dict[str, Any]]] = {}
        for tr in thread_rows:
            threads_by_book.setdefault(int(tr["book_id"]), []).append(
                {
                    "chapter_index": int(tr["chapter_index"] or 0),
                    "sent_id": tr["sent_id"],
                    "target_text": tr["target_text"] or "",
                    "sentence_text": tr["sentence_text"] or "",
                    "context_text": tr["context_text"] or "",
                    "messages": _safe_json_loads(tr["messages_json"], []),
                    "updated_at": tr["updated_at"],
                }
            )

        ocr_by_book: dict[int, list[dict[str, Any]]] = {}
        if include_ocr:
            ocr_rows = conn.execute(
                """
                SELECT book_id, page_index, ocr_json, ocr_updated_at
                FROM manga_pages
                WHERE ocr_json IS NOT NULL
                ORDER BY book_id, page_index
                """
            ).fetchall()
            for orow in ocr_rows:
                ocr_by_book.setdefault(int(orow["book_id"]), []).append(
                    {
                        "page_index": int(orow["page_index"]),
                        "ocr_json": orow["ocr_json"],
                        "ocr_updated_at": orow["ocr_updated_at"],
                    }
                )

        books_payload: list[dict[str, Any]] = []
        for br in book_rows:
            bid = int(br["id"])
            prog = prog_by_book.get(bid)
            entry: dict[str, Any] = {
                "file_hash": br["file_hash"],
                "media_type": br["media_type"] or "novel",
                "title": br["title"],
                "author": br["author"],
                "chapter_count": int(br["chapter_count"] or 0),
                "progress": (
                    {
                        "chapter_index": int(prog["chapter_index"] or 0),
                        "scroll_ratio": float(prog["scroll_ratio"] or 0.0),
                        "last_sent_id": prog["last_sent_id"],
                        "reading_seconds": int(prog["reading_seconds"] or 0),
                        "updated_at": prog["updated_at"],
                    }
                    if prog
                    else None
                ),
                "notes": notes_by_book.get(bid, []),
                "grammar_threads": threads_by_book.get(bid, []),
            }
            if include_ocr and (br["media_type"] or "novel") == "manga":
                entry["manga_ocr"] = ocr_by_book.get(bid, [])
            books_payload.append(entry)

        trouble_rows = conn.execute("SELECT * FROM trouble_items ORDER BY id").fetchall()
        trouble_payload = [
            {
                "item_type": tr["item_type"],
                "item_key": tr["item_key"],
                "display_text": tr["display_text"],
                "reading": tr["reading"] or "",
                "book_hash": hash_by_book_id.get(int(tr["book_id"])) if tr["book_id"] is not None else None,
                "last_chapter_index": tr["last_chapter_index"],
                "sent_id": tr["sent_id"],
                "sent_text": tr["sent_text"],
                "jj_views": int(tr["jj_views"] or 0),
                "en_reveals": int(tr["en_reveals"] or 0),
                "grammar_asks": int(tr["grammar_asks"] or 0),
                "trouble_score": float(tr["trouble_score"] or 0.0),
                "correct_count": int(tr["correct_count"] or 0),
                "wrong_count": int(tr["wrong_count"] or 0),
                "retired": int(tr["retired"] or 0),
                "memory_stage": int(tr["memory_stage"] or 0),
                "next_review_after": tr["next_review_after"],
                "updated_at": tr["updated_at"],
            }
            for tr in trouble_rows
        ]

        dict_rows = conn.execute("SELECT * FROM dict_cache ORDER BY id").fetchall()
        dict_payload = [
            {
                "lemma": dr["lemma"],
                "reading": dr["reading"],
                "jj_json": dr["jj_json"],
                "en_json": dr["en_json"],
                "provider": dr["provider"],
                "model": dr["model"],
                "updated_at": dr["updated_at"],
            }
            for dr in dict_rows
        ]

        quiz_rows = conn.execute("SELECT * FROM quiz_sessions ORDER BY id").fetchall()
        quiz_payload = [
            {
                "book_hash": hash_by_book_id.get(int(qr["book_id"])) if qr["book_id"] is not None else None,
                "chapter_index": qr["chapter_index"],
                "trigger_type": qr["trigger_type"],
                "total_questions": int(qr["total_questions"] or 0),
                "correct_count": int(qr["correct_count"] or 0),
                "questions": _safe_json_loads(qr["questions_json"], []),
                "created_at": qr["created_at"],
            }
            for qr in quiz_rows
        ]

    return {
        "version": SAVE_FORMAT_VERSION,
        "app": "shiori",
        "exported_at": db.utc_now_iso(),
        "preferences": preferences,
        "books": books_payload,
        "trouble_items": trouble_payload,
        "dict_cache": dict_payload,
        "quiz_sessions": quiz_payload,
    }


def import_save_payload(
    payload: dict[str, Any],
    *,
    apply_preferences: bool = True,
) -> dict[str, int]:
    """Merge an exported save payload into SQLite cleanly and idempotently."""
    if not isinstance(payload, dict) or payload.get("version") != SAVE_FORMAT_VERSION:
        raise ValueError("Unsupported or invalid Shiori save file format.")

    summary = {
        "books_matched": 0,
        "books_unmatched": 0,
        "progress_updated": 0,
        "notes_added": 0,
        "notes_updated": 0,
        "grammar_merged": 0,
        "trouble_merged": 0,
        "dict_merged": 0,
        "quizzes_added": 0,
        "ocr_pages_imported": 0,
    }

    if apply_preferences and isinstance(payload.get("preferences"), dict):
        pref_updates = {
            str(k): str(v)
            for k, v in payload["preferences"].items()
            if k in _PORTABLE_PREFERENCE_KEYS and v is not None
        }
        if pref_updates:
            db.update_settings(pref_updates)

    with db.get_conn() as conn:
        book_rows = conn.execute("SELECT id, file_hash FROM books").fetchall()
        book_by_hash = {row["file_hash"]: int(row["id"]) for row in book_rows}

        for bentry in payload.get("books") or []:
            fhash = str(bentry.get("file_hash") or "").strip()
            book_id = book_by_hash.get(fhash)
            if book_id is None:
                summary["books_unmatched"] += 1
                continue
            summary["books_matched"] += 1

            # 1) Reading progress: newest timestamp wins position, max reading_seconds preserved
            inc_prog = bentry.get("progress")
            if isinstance(inc_prog, dict):
                local_prog = conn.execute(
                    "SELECT * FROM reading_progress WHERE book_id = ?", (book_id,)
                ).fetchone()
                inc_secs = max(0, int(inc_prog.get("reading_seconds") or 0))
                inc_ch = int(inc_prog.get("chapter_index") or 0)
                inc_ratio = float(inc_prog.get("scroll_ratio") or 0.0)
                inc_sent = inc_prog.get("last_sent_id")
                inc_ts = str(inc_prog.get("updated_at") or db.utc_now_iso())

                if local_prog is None:
                    conn.execute(
                        """
                        INSERT INTO reading_progress
                            (book_id, chapter_index, scroll_ratio, last_sent_id, reading_seconds, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """,
                        (book_id, inc_ch, inc_ratio, inc_sent, inc_secs, inc_ts),
                    )
                    summary["progress_updated"] += 1
                else:
                    merged_secs = max(int(local_prog["reading_seconds"] or 0), inc_secs)
                    inc_wins = _is_newer(inc_ts, local_prog["updated_at"])
                    new_ch = inc_ch if inc_wins else int(local_prog["chapter_index"] or 0)
                    new_ratio = inc_ratio if inc_wins else float(local_prog["scroll_ratio"] or 0.0)
                    new_sent = inc_sent if inc_wins else local_prog["last_sent_id"]
                    new_ts = inc_ts if inc_wins else local_prog["updated_at"]
                    if (
                        inc_wins
                        or merged_secs != int(local_prog["reading_seconds"] or 0)
                    ):
                        conn.execute(
                            """
                            UPDATE reading_progress
                            SET chapter_index = ?, scroll_ratio = ?, last_sent_id = ?,
                                reading_seconds = ?, updated_at = ?
                            WHERE book_id = ?
                            """,
                            (new_ch, new_ratio, new_sent, merged_secs, new_ts, book_id),
                        )
                        summary["progress_updated"] += 1

            # 2) Highlights & notes: match deduplicating identical highlight spans
            existing_notes = conn.execute(
                "SELECT * FROM reader_notes WHERE book_id = ?", (book_id,)
            ).fetchall()
            notes_by_exact: dict[tuple[Any, ...], dict[str, Any]] = {}
            notes_by_span: dict[tuple[Any, ...], dict[str, Any]] = {}
            for row in existing_notes:
                d = dict(row)
                exact_k = (
                    int(d["chapter_index"]),
                    d["sent_id"] or "",
                    d["quote_text"] or "",
                    d["created_at"] or "",
                )
                notes_by_exact[exact_k] = d
                if d["sent_id"] or d["quote_text"]:
                    span_k = (int(d["chapter_index"]), d["sent_id"] or "", d["quote_text"] or "")
                    notes_by_span[span_k] = d

            for nentry in bentry.get("notes") or []:
                ch_idx = int(nentry.get("chapter_index") or 0)
                sent_id = nentry.get("sent_id")
                quote_text = str(nentry.get("quote_text") or "")
                note_text = str(nentry.get("note_text") or "")
                category = str(nentry.get("category") or "quote")
                color = str(nentry.get("color") or "yellow")
                created_at = str(nentry.get("created_at") or db.utc_now_iso())
                updated_at = str(nentry.get("updated_at") or created_at)

                exact_k = (ch_idx, sent_id or "", quote_text, created_at)
                span_k = (ch_idx, sent_id or "", quote_text)
                matched = notes_by_exact.get(exact_k) or (
                    notes_by_span.get(span_k) if (sent_id or quote_text) else None
                )
                if matched is None:
                    cur = conn.execute(
                        """
                        INSERT INTO reader_notes
                            (book_id, chapter_index, sent_id, quote_text, note_text, category, color, created_at, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (book_id, ch_idx, sent_id, quote_text, note_text, category, color, created_at, updated_at),
                    )
                    new_row = {
                        "id": int(cur.lastrowid),
                        "chapter_index": ch_idx,
                        "sent_id": sent_id,
                        "quote_text": quote_text,
                        "note_text": note_text,
                        "category": category,
                        "color": color,
                        "created_at": created_at,
                        "updated_at": updated_at,
                    }
                    notes_by_exact[exact_k] = new_row
                    if sent_id or quote_text:
                        notes_by_span[span_k] = new_row
                    summary["notes_added"] += 1
                elif _is_newer(updated_at, matched.get("updated_at")) or (
                    not matched.get("note_text") and note_text
                ):
                    merged_note_text = note_text or matched.get("note_text") or ""
                    conn.execute(
                        """
                        UPDATE reader_notes
                        SET note_text = ?, category = ?, color = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            merged_note_text,
                            category,
                            color,
                            _newer_timestamp(updated_at, matched.get("updated_at")),
                            matched["id"],
                        ),
                    )
                    matched["note_text"] = merged_note_text
                    matched["updated_at"] = _newer_timestamp(updated_at, matched.get("updated_at"))
                    summary["notes_updated"] += 1

            # 3) Grammar & Translate threads
            for gentry in bentry.get("grammar_threads") or []:
                ch_idx = int(gentry.get("chapter_index") or 0)
                sent_id = str(gentry.get("sent_id") or "")
                target_text = str(gentry.get("target_text") or "")
                sentence_text = str(gentry.get("sentence_text") or "")
                context_text = str(gentry.get("context_text") or "")
                inc_msgs = gentry.get("messages") or []
                inc_ts = str(gentry.get("updated_at") or db.utc_now_iso())

                local_thread = conn.execute(
                    """
                    SELECT * FROM grammar_threads
                    WHERE book_id = ? AND chapter_index = ? AND sent_id = ? AND target_text = ?
                    """,
                    (book_id, ch_idx, sent_id, target_text),
                ).fetchone()
                if local_thread is None:
                    conn.execute(
                        """
                        INSERT INTO grammar_threads
                            (book_id, chapter_index, sent_id, target_text, sentence_text, context_text, messages_json, updated_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            book_id,
                            ch_idx,
                            sent_id,
                            target_text,
                            sentence_text,
                            context_text,
                            json.dumps(inc_msgs, ensure_ascii=False),
                            inc_ts,
                        ),
                    )
                    summary["grammar_merged"] += 1
                else:
                    loc_msgs = json.loads(local_thread["messages_json"] or "[]")
                    should_take_incoming = len(inc_msgs) > len(loc_msgs) or (
                        len(inc_msgs) == len(loc_msgs)
                        and _is_newer(inc_ts, local_thread["updated_at"])
                    )
                    if should_take_incoming:
                        conn.execute(
                            """
                            UPDATE grammar_threads
                            SET sentence_text = ?, context_text = ?, messages_json = ?, updated_at = ?
                            WHERE id = ?
                            """,
                            (
                                sentence_text or local_thread["sentence_text"],
                                context_text or local_thread["context_text"],
                                json.dumps(inc_msgs, ensure_ascii=False),
                                _newer_timestamp(inc_ts, local_thread["updated_at"]),
                                local_thread["id"],
                            ),
                        )
                        summary["grammar_merged"] += 1

            # 4) Pre-cached manga OCR pages (optional in save file)
            for ocr_entry in bentry.get("manga_ocr") or []:
                page_idx = int(ocr_entry.get("page_index") or 0)
                inc_ocr = ocr_entry.get("ocr_json")
                inc_ocr_ts = ocr_entry.get("ocr_updated_at")
                if not inc_ocr:
                    continue
                local_page = conn.execute(
                    "SELECT id, ocr_json, ocr_updated_at FROM manga_pages WHERE book_id = ? AND page_index = ?",
                    (book_id, page_idx),
                ).fetchone()
                if local_page is not None and (
                    not local_page["ocr_json"] or _is_newer(inc_ocr_ts, local_page["ocr_updated_at"])
                ):
                    conn.execute(
                        "UPDATE manga_pages SET ocr_json = ?, ocr_updated_at = ? WHERE id = ?",
                        (inc_ocr, inc_ocr_ts or db.utc_now_iso(), local_page["id"]),
                    )
                    summary["ocr_pages_imported"] += 1

        # 5) Trouble Radar items
        for tentry in payload.get("trouble_items") or []:
            itype = str(tentry.get("item_type") or "")
            ikey = str(tentry.get("item_key") or "")
            if not itype or not ikey:
                continue
            mapped_book_id = book_by_hash.get(str(tentry.get("book_hash") or ""))
            inc_ts = str(tentry.get("updated_at") or db.utc_now_iso())

            local_t = conn.execute(
                "SELECT * FROM trouble_items WHERE item_type = ? AND item_key = ?",
                (itype, ikey),
            ).fetchone()
            if local_t is None:
                conn.execute(
                    """
                    INSERT INTO trouble_items (
                        item_type, item_key, display_text, reading, book_id,
                        last_chapter_index, sent_id, sent_text,
                        jj_views, en_reveals, grammar_asks, trouble_score,
                        correct_count, wrong_count, retired, memory_stage,
                        next_review_after, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        itype,
                        ikey,
                        str(tentry.get("display_text") or ""),
                        str(tentry.get("reading") or ""),
                        mapped_book_id,
                        tentry.get("last_chapter_index"),
                        tentry.get("sent_id"),
                        tentry.get("sent_text"),
                        int(tentry.get("jj_views") or 0),
                        int(tentry.get("en_reveals") or 0),
                        int(tentry.get("grammar_asks") or 0),
                        float(tentry.get("trouble_score") or 0.0),
                        int(tentry.get("correct_count") or 0),
                        int(tentry.get("wrong_count") or 0),
                        int(tentry.get("retired") or 0),
                        int(tentry.get("memory_stage") or 0),
                        tentry.get("next_review_after"),
                        inc_ts,
                    ),
                )
                summary["trouble_merged"] += 1
            else:
                inc_wins = _is_newer(inc_ts, local_t["updated_at"])
                new_jj = max(int(local_t["jj_views"] or 0), int(tentry.get("jj_views") or 0))
                new_en = max(int(local_t["en_reveals"] or 0), int(tentry.get("en_reveals") or 0))
                new_gr = max(int(local_t["grammar_asks"] or 0), int(tentry.get("grammar_asks") or 0))
                new_ok = max(int(local_t["correct_count"] or 0), int(tentry.get("correct_count") or 0))
                new_bad = max(int(local_t["wrong_count"] or 0), int(tentry.get("wrong_count") or 0))
                counters_changed = (
                    new_jj != int(local_t["jj_views"] or 0)
                    or new_en != int(local_t["en_reveals"] or 0)
                    or new_gr != int(local_t["grammar_asks"] or 0)
                    or new_ok != int(local_t["correct_count"] or 0)
                    or new_bad != int(local_t["wrong_count"] or 0)
                )
                if inc_wins or counters_changed:
                    conn.execute(
                        """
                        UPDATE trouble_items
                        SET jj_views = ?, en_reveals = ?, grammar_asks = ?,
                            correct_count = ?, wrong_count = ?,
                            trouble_score = ?, retired = ?, memory_stage = ?,
                            next_review_after = ?,
                            book_id = COALESCE(?, book_id),
                            last_chapter_index = COALESCE(?, last_chapter_index),
                            sent_id = COALESCE(?, sent_id),
                            sent_text = COALESCE(?, sent_text),
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            new_jj,
                            new_en,
                            new_gr,
                            new_ok,
                            new_bad,
                            float(tentry.get("trouble_score") or 0.0)
                            if inc_wins
                            else float(local_t["trouble_score"] or 0.0),
                            int(tentry.get("retired") or 0)
                            if inc_wins
                            else int(local_t["retired"] or 0),
                            int(tentry.get("memory_stage") or 0)
                            if inc_wins
                            else int(local_t["memory_stage"] or 0),
                            tentry.get("next_review_after")
                            if inc_wins
                            else local_t["next_review_after"],
                            mapped_book_id if inc_wins else local_t["book_id"],
                            tentry.get("last_chapter_index")
                            if inc_wins
                            else local_t["last_chapter_index"],
                            tentry.get("sent_id") if inc_wins else local_t["sent_id"],
                            tentry.get("sent_text") if inc_wins else local_t["sent_text"],
                            _newer_timestamp(inc_ts, local_t["updated_at"]),
                            local_t["id"],
                        ),
                    )
                    summary["trouble_merged"] += 1

        # 6) Dictionary J-J / EN cache
        for dentry in payload.get("dict_cache") or []:
            lemma = str(dentry.get("lemma") or "")
            reading = str(dentry.get("reading") or "")
            if not lemma:
                continue
            inc_jj = dentry.get("jj_json")
            inc_en = dentry.get("en_json")
            inc_ts = str(dentry.get("updated_at") or db.utc_now_iso())

            local_d = conn.execute(
                "SELECT * FROM dict_cache WHERE lemma = ? AND reading = ?",
                (lemma, reading),
            ).fetchone()
            if local_d is None:
                conn.execute(
                    """
                    INSERT INTO dict_cache (lemma, reading, jj_json, en_json, provider, model, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        lemma,
                        reading,
                        inc_jj,
                        inc_en,
                        dentry.get("provider"),
                        dentry.get("model"),
                        inc_ts,
                    ),
                )
                summary["dict_merged"] += 1
            else:
                inc_wins = _is_newer(inc_ts, local_d["updated_at"])
                merged_jj = (
                    (inc_jj if (inc_wins and inc_jj) else local_d["jj_json"]) or inc_jj
                )
                merged_en = (
                    (inc_en if (inc_wins and inc_en) else local_d["en_json"]) or inc_en
                )
                if (
                    merged_jj != local_d["jj_json"]
                    or merged_en != local_d["en_json"]
                ):
                    conn.execute(
                        """
                        UPDATE dict_cache
                        SET jj_json = ?, en_json = ?,
                            provider = COALESCE(?, provider),
                            model = COALESCE(?, model),
                            updated_at = ?
                        WHERE id = ?
                        """,
                        (
                            merged_jj,
                            merged_en,
                            dentry.get("provider") if inc_wins else local_d["provider"],
                            dentry.get("model") if inc_wins else local_d["model"],
                            _newer_timestamp(inc_ts, local_d["updated_at"]),
                            local_d["id"],
                        ),
                    )
                    summary["dict_merged"] += 1

        # 7) Quiz sessions (deduplicated by timestamp + trigger + counts)
        for qentry in payload.get("quiz_sessions") or []:
            created_at = str(qentry.get("created_at") or "")
            trigger_type = str(qentry.get("trigger_type") or "")
            total_q = int(qentry.get("total_questions") or 0)
            correct_c = int(qentry.get("correct_count") or 0)
            if not created_at:
                continue
            exists_q = conn.execute(
                """
                SELECT 1 FROM quiz_sessions
                WHERE created_at = ? AND trigger_type = ? AND total_questions = ? AND correct_count = ?
                """,
                (created_at, trigger_type, total_q, correct_c),
            ).fetchone()
            if exists_q is None:
                mapped_book_id = book_by_hash.get(str(qentry.get("book_hash") or ""))
                conn.execute(
                    """
                    INSERT INTO quiz_sessions
                        (book_id, chapter_index, trigger_type, total_questions, correct_count, questions_json, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        mapped_book_id,
                        qentry.get("chapter_index"),
                        trigger_type,
                        total_q,
                        correct_c,
                        json.dumps(qentry.get("questions") or [], ensure_ascii=False),
                        created_at,
                    ),
                )
                summary["quizzes_added"] += 1

    return summary


def write_save_file_atomic(target_path: Path, payload: dict[str, Any]) -> int:
    """Write portable save JSON atomically via a sibling temp file + os.replace()."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    raw = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
    fd, tmp_name = tempfile.mkstemp(
        prefix=".shiori_save_", suffix=".tmp", dir=str(target_path.parent)
    )
    try:
        with os.fdopen(fd, "wb") as fh:
            fh.write(raw)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, target_path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    return len(raw)


def sync_with_file(
    target_path: Path,
    *,
    include_ocr: bool = False,
    apply_preferences: bool = False,
) -> dict[str, Any]:
    """Merge existing target_path save file (if present) and write merged state back."""
    imported: dict[str, int] | None = None
    if target_path.is_file():
        data = json.loads(target_path.read_text(encoding="utf-8"))
        imported = import_save_payload(data, apply_preferences=apply_preferences)
    exported = export_save_payload(include_ocr=include_ocr)
    written_bytes = write_save_file_atomic(target_path, exported)
    return {
        "path": str(target_path),
        "imported": imported,
        "exported_bytes": written_bytes,
        "synced_at": exported["exported_at"],
    }


def sync_with_configured_file(
    *,
    include_ocr: bool | None = None,
    apply_preferences: bool = False,
) -> dict[str, Any] | None:
    """Sync with the configured SHIORI_SAVE_FILE / sync_save_path if set."""
    target = resolve_sync_file_path()
    if target is None:
        return None
    if include_ocr is None:
        include_ocr = (
            db.get_all_settings().get("sync_include_ocr", "false").strip().lower() == "true"
        )
    return sync_with_file(target, include_ocr=include_ocr, apply_preferences=apply_preferences)


def get_sync_status() -> dict[str, Any]:
    """Return active storage paths, configured save file status, and item counts."""
    settings = db.get_all_settings()
    resolved = resolve_sync_file_path()
    file_exists = bool(resolved and resolved.is_file())
    file_mtime = (
        datetime.fromtimestamp(resolved.stat().st_mtime, tz=timezone.utc).isoformat()
        if file_exists and resolved is not None
        else None
    )

    with db.get_conn() as conn:
        counts = {
            "books": int(conn.execute("SELECT COUNT(*) FROM books").fetchone()[0]),
            "notes": int(conn.execute("SELECT COUNT(*) FROM reader_notes").fetchone()[0]),
            "grammar_threads": int(conn.execute("SELECT COUNT(*) FROM grammar_threads").fetchone()[0]),
            "trouble_items": int(conn.execute("SELECT COUNT(*) FROM trouble_items").fetchone()[0]),
            "dict_cache": int(conn.execute("SELECT COUNT(*) FROM dict_cache").fetchone()[0]),
            "ocr_pages": int(
                conn.execute("SELECT COUNT(*) FROM manga_pages WHERE ocr_json IS NOT NULL").fetchone()[0]
            ),
        }

    return {
        "data_dir": str(config.DATA_DIR),
        "books_dir": str(config.BOOKS_DIR),
        "manga_dir": str(config.MANGA_DIR),
        "db_path": str(db.get_db_path()),
        "sync_save_path": str(resolved) if resolved else "",
        "sync_file_exists": file_exists,
        "sync_file_mtime": file_mtime,
        "sync_include_ocr": settings.get("sync_include_ocr", "false") == "true",
        "counts": counts,
    }
