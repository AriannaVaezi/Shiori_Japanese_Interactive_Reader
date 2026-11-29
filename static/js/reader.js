/** Chapter reader view, vertical/horizontal layouts, furigana modes, and scroll persistence. */

import { api } from "./api.js";
import {
  closeGrammarDrawer,
  dockGrammarDrawer,
  loadChapterGrammarThreads,
  openGrammarForSentence,
} from "./grammar.js";
import { closeLookup, openSelectionLookup, openWordLookup } from "./lookup.js";
import { closeTimerPopover } from "./timer.js";
import {
  HIGHLIGHT_COLORS,
  applyQuoteHighlightToElements,
  extractCleanText,
  extractRangeCleanText,
  state,
  unwrapUserHighlights,
} from "./state.js";

const libraryView = document.getElementById("library-view");
const readerView = document.getElementById("reader-view");
const mangaView = document.getElementById("manga-view");
const mangaTokensEl = document.getElementById("manga-text-tokens");
const bookTitleEl = document.getElementById("reader-book-title");
const chapterSelect = document.getElementById("chapter-select");
const btnBack = document.getElementById("btn-back-library");
const btnPrev = document.getElementById("btn-prev-chap");
const btnNext = document.getElementById("btn-next-chap");
const btnFooterPrev = document.getElementById("btn-footer-prev");
const btnFooterNext = document.getElementById("btn-footer-next");
const footerNav = document.getElementById("chapter-footer");
const footerLabel = document.getElementById("footer-chap-label");

const btnWriting = document.getElementById("btn-toggle-writing");
const btnBookView = document.getElementById("btn-toggle-book-view");
const btnFurigana = document.getElementById("btn-cycle-furigana");
const btnFontDown = document.getElementById("btn-font-down");
const btnFontUp = document.getElementById("btn-font-up");
const btnTheme = document.getElementById("btn-cycle-theme");
const btnThemeLib = document.getElementById("btn-cycle-theme-lib");
const btnHighlights = document.getElementById("btn-toggle-highlights");
const btnMangaMarks = document.getElementById("btn-manga-hide-marks");
const btnReaderFullscreen = document.getElementById("btn-reader-fullscreen");
const readerFsHoverZone = document.getElementById("reader-fs-hover-zone");

const viewport = document.getElementById("reader-viewport");
const contentEl = document.getElementById("reader-content");
const selectionTooltip = document.getElementById("selection-tooltip");
const btnSelLookup = document.getElementById("btn-sel-lookup");
const btnSelTranslate = document.getElementById("btn-sel-translate");
const btnSelChat = document.getElementById("btn-sel-chat");
const btnSelSaveNote = document.getElementById("btn-sel-save-note");
const btnSelAskGrammar = document.getElementById("btn-sel-ask-grammar");
const btnSelUnhighlight = document.getElementById("btn-sel-unhighlight");

let onBackLibraryCb = null;
let onChapterQuizCb = null;
let onSaveNoteCb = null;
let onChapterOpenedCb = null;
let onOpenMangaCb = null;
let onHighlightCreatedCb = null;
let pendingSelection = null;
let saveScrollTimer = null;
let lastProgressSavedMs = Date.now();
let suppressSelectionClickUntil = 0;

let pseudoReaderFullscreen = false;
let fullBookSessionNonce = 0;
let fullBookObserver = null;
let fullBookScrollRaf = null;
let suppressFullBookScrollUntil = 0;
let lastStableReaderAnchor = null;
let pendingFullscreenRestore = null;
let fullscreenRestoreTimer = null;
const fullBookLoadedChapters = new Map();
const fullBookLoadingChapters = new Map();

const FURIGANA_MODES = ["all", "trouble", "hover", "off"];
const FURIGANA_LABELS = {
  all: "振り仮名: All",
  trouble: "振り仮名: Trouble",
  hover: "振り仮名: Hover",
  off: "振り仮名: Off",
};
const THEME_MODES = ["paper", "sepia", "dark"];
const THEME_LABELS = { paper: "Paper", sepia: "Sepia", dark: "Dark" };
const THEME_BAR_COLORS = {
  paper: { bg: "#f8f7f4", dark: false },
  sepia: { bg: "#f3ead8", dark: false },
  dark: { bg: "#15171c", dark: true },
};
const MARKS_MODES = ["false", "highlights_only", "true"];
const MARKS_LABELS = {
  false: "Marks: All",
  highlights_only: "Marks: Highlights",
  true: "Marks: Hidden",
};

export function normalizeMarksMode(rawVal) {
  const s = String(rawVal || "false");
  return MARKS_MODES.includes(s) ? s : "false";
}

function isFullBookMode() {
  return state.settings.novel_view_mode === "full";
}

function resolveChapterIndexFromNode(node) {
  const sec = node?.closest?.(".book-chapter-section");
  if (sec?.dataset.chapterIndex != null) {
    return Number(sec.dataset.chapterIndex);
  }
  return state.currentChapter?.chapter_index ?? null;
}

function isReaderFullscreenActive() {
  return (Boolean(document.fullscreenElement) || pseudoReaderFullscreen) && !readerView.hidden;
}

function setReaderFullscreenBarsOpen(open) {
  document.documentElement.classList.toggle("reader-fs-bars-open", Boolean(open));
}

function syncReaderFullscreenUi() {
  const active = isReaderFullscreenActive();
  document.documentElement.classList.toggle("reader-fullscreen", active);
  if (!active) {
    setReaderFullscreenBarsOpen(false);
  }
  if (btnReaderFullscreen) {
    btnReaderFullscreen.textContent = active ? "⛶ Exit Full" : "⛶ Fullscreen";
  }
}

function captureReaderAnchor() {
  if (!state.currentBook || !state.currentChapter || readerView.hidden) return null;
  const chIdx = state.currentChapter.chapter_index;
  return {
    bookId: state.currentBook.id,
    chapterIndex: chIdx,
    anchorSent: findVisibleAnchorSentence(chIdx),
    scrollRatio: getScrollRatio(),
  };
}

function cancelPendingFullscreenRestore() {
  clearTimeout(fullscreenRestoreTimer);
  fullscreenRestoreTimer = null;
  pendingFullscreenRestore = null;
}

function applyReaderAnchorSnapshot(snap) {
  if (!snap || readerView.hidden || !state.currentBook || state.currentBook.id !== snap.bookId) {
    return;
  }
  suppressFullBookScrollTracking(500);
  if (isFullBookMode() && state.currentChapter?.chapter_index !== snap.chapterIndex) {
    chapterSelect.value = String(snap.chapterIndex);
    setActiveFullBookChapter(snap.chapterIndex);
  }
  if (!(snap.anchorSent && scrollToAnchorSentence(snap.anchorSent, snap.chapterIndex))) {
    setScrollRatio(snap.scrollRatio, snap.chapterIndex);
  }
}

function scheduleFullscreenRestore(snap) {
  if (!snap) return;
  pendingFullscreenRestore = snap;
  clearTimeout(fullscreenRestoreTimer);
  applyReaderAnchorSnapshot(snap);
  requestAnimationFrame(() => {
    if (pendingFullscreenRestore === snap) {
      applyReaderAnchorSnapshot(snap);
    }
  });
  fullscreenRestoreTimer = setTimeout(() => {
    if (pendingFullscreenRestore === snap) {
      applyReaderAnchorSnapshot(snap);
      pendingFullscreenRestore = null;
      lastStableReaderAnchor = captureReaderAnchor();
    }
  }, 160);
}

export async function toggleReaderFullscreen(forceState = null) {
  if (readerView.hidden) return;
  const snap = captureReaderAnchor() || lastStableReaderAnchor;
  btnReaderFullscreen?.blur();
  suppressFullBookScrollTracking(900);
  pendingFullscreenRestore = snap;

  const wantFullscreen = forceState != null ? Boolean(forceState) : !isReaderFullscreenActive();

  if (wantFullscreen) {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        pseudoReaderFullscreen = false;
      } catch {
        pseudoReaderFullscreen = true;
      }
    } else {
      pseudoReaderFullscreen = true;
    }
  } else {
    pseudoReaderFullscreen = false;
    if (document.fullscreenElement && document.exitFullscreen) {
      try {
        await document.exitFullscreen();
      } catch {
        // ignore exit error
      }
    }
  }
  syncReaderFullscreenUi();
  if (snap) scheduleFullscreenRestore(snap);
}

export function applyVisualSettings() {
  const s = state.settings;
  const theme = THEME_MODES.includes(s.theme) ? s.theme : "paper";
  const furi = FURIGANA_MODES.includes(s.furigana_mode) ? s.furigana_mode : "all";
  const writing = s.reading_mode === "vertical" ? "vertical" : "horizontal";
  const fontSize = Math.max(14, Math.min(32, parseInt(s.font_size || "20", 10) || 20));
  const marksMode = normalizeMarksMode(s.hide_annotations);
  const fullBook = isFullBookMode();

  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.furigana = furi;
  document.documentElement.dataset.hideAnnotations = marksMode;
  document.documentElement.style.setProperty("--reader-font-size", `${fontSize}px`);

  const barColors = THEME_BAR_COLORS[theme] || THEME_BAR_COLORS.paper;
  const themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute("content", barColors.bg);
  }
  if (window.ShioriAndroid && typeof window.ShioriAndroid.setThemeColor === "function") {
    try {
      window.ShioriAndroid.setThemeColor(barColors.bg, Boolean(barColors.dark));
    } catch {
      // ignore JS bridge error
    }
  }

  viewport.classList.toggle("mode-vertical", writing === "vertical");
  viewport.classList.toggle("mode-horizontal", writing !== "vertical");

  btnWriting.textContent = writing === "vertical" ? "縦 Vertical" : "横 Horizontal";
  if (btnBookView) {
    btnBookView.textContent = fullBook ? "View: Full Book" : "View: Chapter";
    btnBookView.classList.toggle("btn-primary", fullBook);
  }
  btnFurigana.textContent = FURIGANA_LABELS[furi];
  btnTheme.textContent = THEME_LABELS[theme];
  if (btnThemeLib) {
    btnThemeLib.textContent = `Theme: ${THEME_LABELS[theme]}`;
  }
  const marksLabel = MARKS_LABELS[marksMode];
  const marksActive = marksMode !== "false";
  if (btnHighlights) {
    btnHighlights.textContent = marksLabel;
    btnHighlights.classList.toggle("btn-primary", marksActive);
  }
  if (btnMangaMarks) {
    btnMangaMarks.textContent = marksLabel;
    btnMangaMarks.classList.toggle("btn-primary", marksActive);
  }
}

function suppressFullBookScrollTracking(ms = 450) {
  suppressFullBookScrollUntil = Math.max(suppressFullBookScrollUntil, Date.now() + ms);
}

function findVisibleAnchorSentence(chapterIndex = null) {
  const chIdx = chapterIndex ?? state.currentChapter?.chapter_index;
  const root =
    isFullBookMode() && chIdx != null
      ? contentEl.querySelector(`.book-chapter-section[data-chapter-index="${chIdx}"]`) || contentEl
      : contentEl;
  if (!root) return null;
  const vpRect = viewport.getBoundingClientRect();
  const vertical = state.settings.reading_mode === "vertical";
  for (const el of root.querySelectorAll(".sent")) {
    const r = el.getBoundingClientRect();
    if (vertical) {
      if (r.left <= vpRect.right - 4) {
        return { sentId: el.dataset.sentId, offset: vpRect.right - r.right };
      }
    } else if (r.bottom >= vpRect.top + 4) {
      return { sentId: el.dataset.sentId, offset: r.top - vpRect.top };
    }
  }
  return null;
}

function scrollToAnchorSentence(anchor, chapterIndex = null) {
  if (!anchor?.sentId) return false;
  const chIdx = chapterIndex ?? state.currentChapter?.chapter_index;
  const root =
    isFullBookMode() && chIdx != null
      ? contentEl.querySelector(`.book-chapter-section[data-chapter-index="${chIdx}"]`) || contentEl
      : contentEl;
  const target = root?.querySelector(`.sent[data-sent-id="${CSS.escape(anchor.sentId)}"]`);
  if (!target) return false;
  const vpRect = viewport.getBoundingClientRect();
  const r = target.getBoundingClientRect();
  suppressFullBookScrollTracking(250);
  if (state.settings.reading_mode === "vertical") {
    viewport.scrollTop = 0;
    viewport.scrollLeft += r.right - vpRect.right + (anchor.offset || 0);
  } else {
    viewport.scrollLeft = 0;
    viewport.scrollTop = Math.max(0, viewport.scrollTop + (r.top - vpRect.top) - (anchor.offset || 0));
  }
  return true;
}

function getScrollRatio() {
  if (isFullBookMode() && state.currentChapter) {
    const sec = contentEl.querySelector(
      `.book-chapter-section[data-chapter-index="${state.currentChapter.chapter_index}"]`
    );
    if (sec) {
      const vpRect = viewport.getBoundingClientRect();
      const secRect = sec.getBoundingClientRect();
      if (state.settings.reading_mode === "vertical") {
        const scrollable = Math.max(0, secRect.width - viewport.clientWidth);
        if (scrollable <= 0) return 0;
        return Math.min(1, Math.max(0, (secRect.right - vpRect.right) / scrollable));
      }
      const scrollable = Math.max(0, secRect.height - viewport.clientHeight);
      if (scrollable <= 0) return 0;
      return Math.min(1, Math.max(0, (vpRect.top - secRect.top) / scrollable));
    }
  }
  if (state.settings.reading_mode === "vertical") {
    const maxScroll = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    if (maxScroll <= 0) return 0;
    return Math.min(1, Math.max(0, Math.abs(viewport.scrollLeft) / maxScroll));
  }
  const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
  if (maxScroll <= 0) return 0;
  return Math.min(1, Math.max(0, viewport.scrollTop / maxScroll));
}

function setScrollRatio(ratio, targetChapterIndex = null) {
  const clamped = Math.min(1, Math.max(0, Number(ratio) || 0));
  const chIdx = targetChapterIndex ?? state.currentChapter?.chapter_index;
  if (isFullBookMode() && chIdx != null) {
    const sec = contentEl.querySelector(
      `.book-chapter-section[data-chapter-index="${chIdx}"]`
    );
    if (sec) {
      const vpRect = viewport.getBoundingClientRect();
      const secRect = sec.getBoundingClientRect();
      suppressFullBookScrollTracking(250);
      if (state.settings.reading_mode === "vertical") {
        viewport.scrollTop = 0;
        const scrollable = Math.max(0, secRect.width - viewport.clientWidth);
        const delta = secRect.right - vpRect.right - clamped * scrollable;
        viewport.scrollLeft += delta;
      } else {
        viewport.scrollLeft = 0;
        const scrollable = Math.max(0, secRect.height - viewport.clientHeight);
        const pad = clamped <= 0.005 ? 12 : 0;
        const targetTop = viewport.scrollTop + (secRect.top - vpRect.top) - pad + clamped * scrollable;
        viewport.scrollTop = Math.max(0, targetTop);
      }
      return;
    }
  }
  if (state.settings.reading_mode === "vertical") {
    const maxScroll = Math.max(0, viewport.scrollWidth - viewport.clientWidth);
    viewport.scrollTop = 0;
    viewport.scrollLeft = -(clamped * maxScroll);
  } else {
    const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    viewport.scrollLeft = 0;
    viewport.scrollTop = clamped * maxScroll;
  }
}

async function flushProgress(extraDelta = false, { keepalive = false } = {}) {
  if (!state.currentBook || !state.currentChapter || readerView.hidden) return;
  const now = Date.now();
  let deltaSec = 0;
  if (extraDelta && document.visibilityState === "visible" && now - state.lastActivityMs < 65000) {
    deltaSec = Math.min(60, Math.max(0, Math.round((now - lastProgressSavedMs) / 1000)));
  }
  lastProgressSavedMs = now;
  try {
    await api.saveProgress(
      state.currentBook.id,
      {
        chapter_index: state.currentChapter.chapter_index,
        scroll_ratio: getScrollRatio(),
        reading_seconds_delta: deltaSec,
      },
      { keepalive }
    );
  } catch {
    // ignore transient progress save errors
  }
}

function scheduleProgressSave() {
  state.lastActivityMs = Date.now();
  clearTimeout(saveScrollTimer);
  saveScrollTimer = setTimeout(() => flushProgress(true), 700);
}

export function hideSelectionTooltip() {
  selectionTooltip.hidden = true;
  selectionTooltip.classList.remove("touch-docked");
  document.documentElement.classList.remove("sel-tooltip-docked");
  pendingSelection = null;
}

function isTouchOrNarrowViewport() {
  return window.matchMedia?.("(pointer: coarse)")?.matches || window.innerWidth <= 768;
}

function applyTokenHighlights(troubleKeys, stickyKeys, targetRoot = contentEl) {
  const troubleSet = new Set(troubleKeys || []);
  const stickySet = new Set(stickyKeys || []);
  targetRoot.querySelectorAll(".tok").forEach((el) => {
    const key = `${el.dataset.lemma || ""}|${el.dataset.reading || ""}`;
    el.classList.toggle("trouble-word", troubleSet.has(key));
    el.classList.toggle("sticky-word", stickySet.has(key));
  });
}

function applyChapterNoteHighlights(notes, targetRoot = contentEl) {
  unwrapUserHighlights(targetRoot);
  targetRoot.querySelectorAll(".sent").forEach((el) => {
    el.classList.remove("has-note", ...HIGHLIGHT_COLORS.map((c) => `hl-${c}`));
    delete el.dataset.noteId;
  });

  const sentList = [...targetRoot.querySelectorAll(".sent")];
  for (const note of notes || []) {
    const color = HIGHLIGHT_COLORS.includes(note.color) ? note.color : "";
    if (!color) continue;
    const sentEl = note.sent_id
      ? sentList.find((el) => el.dataset.sentId === note.sent_id) || null
      : null;

    const wrapped =
      note.quote_text &&
      applyQuoteHighlightToElements([targetRoot], note.quote_text, {
        color,
        noteId: note.id,
        anchorEl: sentEl,
      });
    if (!wrapped && sentEl) {
      sentEl.classList.remove(...HIGHLIGHT_COLORS.map((c) => `hl-${c}`));
      sentEl.classList.add("has-note", `hl-${color}`);
      sentEl.dataset.noteId = String(note.id);
    }
  }
}

export async function refreshChapterHighlights() {
  if (!state.currentBook || !state.currentChapter || readerView.hidden) return;
  try {
    if (isFullBookMode()) {
      const [troubleRes, notesRes] = await Promise.all([
        api.getTrouble({
          bookId: state.currentBook.id,
          includeRetired: false,
          limit: 300,
        }),
        api.listNotes({
          bookId: state.currentBook.id,
          limit: 500,
        }),
      ]);
      const active = troubleRes.items || [];
      const troubleKeys = active
        .filter((i) => i.item_type === "word" && (i.memory_stage || 0) === 0)
        .map((i) => i.item_key);
      const stickyKeys = active
        .filter((i) => i.item_type === "word" && i.trouble_score >= 3.0)
        .map((i) => i.item_key);
      const notesByChap = new Map();
      for (const note of [...(notesRes.notes || [])].reverse()) {
        const ch = Number(note.chapter_index);
        if (!notesByChap.has(ch)) notesByChap.set(ch, []);
        notesByChap.get(ch).push(note);
      }
      contentEl.querySelectorAll(".book-chapter-section[data-loaded='true']").forEach((sec) => {
        const ch = Number(sec.dataset.chapterIndex);
        applyTokenHighlights(troubleKeys, stickyKeys, sec);
        applyChapterNoteHighlights(notesByChap.get(ch) || [], sec);
      });
      return;
    }

    const [troubleRes, notesRes] = await Promise.all([
      api.getTrouble({
        bookId: state.currentBook.id,
        includeRetired: false,
        limit: 200,
      }),
      api.listNotes({
        bookId: state.currentBook.id,
        chapterIndex: state.currentChapter.chapter_index,
        limit: 200,
      }),
    ]);
    const active = troubleRes.items || [];
    const troubleKeys = active
      .filter((i) => i.item_type === "word" && (i.memory_stage || 0) === 0)
      .map((i) => i.item_key);
    const stickyKeys = active
      .filter((i) => i.item_type === "word" && i.trouble_score >= 3.0)
      .map((i) => i.item_key);
    applyTokenHighlights(troubleKeys, stickyKeys);
    applyChapterNoteHighlights([...(notesRes.notes || [])].reverse());
  } catch {
    // ignore transient highlight refresh error
  }
}

function updateNavControls() {
  if (!state.currentBook || !state.currentChapter) return;
  const idx = state.currentChapter.chapter_index;
  const total = state.currentChapter.total_chapters;
  chapterSelect.value = String(idx);
  btnPrev.disabled = idx <= 0;
  btnFooterPrev.disabled = idx <= 0;
  btnNext.disabled = idx >= total - 1;
  btnFooterNext.disabled = idx >= total - 1;
  footerLabel.textContent = `${state.currentChapter.title} (${idx + 1} / ${total})`;
  footerNav.hidden = false;
}

function teardownFullBookState() {
  fullBookSessionNonce += 1;
  fullBookObserver?.disconnect();
  fullBookObserver = null;
  if (fullBookScrollRaf) {
    cancelAnimationFrame(fullBookScrollRaf);
    fullBookScrollRaf = null;
  }
  fullBookLoadedChapters.clear();
  fullBookLoadingChapters.clear();
}

function applySectionHighlights(sectionEl, chapter) {
  applyTokenHighlights(chapter.trouble_keys || [], chapter.sticky_keys || [], sectionEl);
  applyChapterNoteHighlights(chapter.chapter_notes || [], sectionEl);
  const gIds = new Set(chapter.grammar_sent_ids || []);
  sectionEl.querySelectorAll(".sent").forEach((el) => {
    el.classList.toggle("has-grammar", gIds.has(el.dataset.sentId));
  });
}

async function hydrateFullBookChapter(bookId, chapterIndex, session) {
  if (session !== fullBookSessionNonce) return null;
  if (fullBookLoadedChapters.has(chapterIndex)) {
    return fullBookLoadedChapters.get(chapterIndex);
  }
  if (fullBookLoadingChapters.has(chapterIndex)) {
    return fullBookLoadingChapters.get(chapterIndex);
  }

  const prom = (async () => {
    const chapter = await api.getChapter(bookId, chapterIndex);
    if (session !== fullBookSessionNonce) return null;
    fullBookLoadedChapters.set(chapterIndex, chapter);

    const sectionEl = contentEl.querySelector(
      `.book-chapter-section[data-chapter-index="${chapterIndex}"]`
    );
    const bodyEl = sectionEl?.querySelector(".book-chapter-body");
    if (sectionEl && bodyEl && sectionEl.dataset.loaded !== "true") {
      const activeIdx = state.currentChapter?.chapter_index;
      const vertical = state.settings.reading_mode === "vertical";
      const vpRect = viewport.getBoundingClientRect();
      let anchorEl = null;
      let anchorBefore = null;
      if (activeIdx != null && activeIdx !== chapterIndex) {
        const activeSec = contentEl.querySelector(
          `.book-chapter-section[data-chapter-index="${activeIdx}"]`
        );
        if (activeSec) {
          anchorEl =
            [...activeSec.querySelectorAll(".sent")].find((el) => {
              const r = el.getBoundingClientRect();
              return vertical ? r.left <= vpRect.right - 4 : r.bottom >= vpRect.top + 4;
            }) || activeSec;
          anchorBefore = anchorEl.getBoundingClientRect();
        }
      }

      bodyEl.innerHTML = chapter.html || "";
      sectionEl.dataset.loaded = "true";
      applySectionHighlights(sectionEl, chapter);

      if (anchorEl && anchorBefore) {
        const anchorAfter = anchorEl.getBoundingClientRect();
        if (vertical) {
          const dx = anchorAfter.right - anchorBefore.right;
          if (Math.abs(dx) > 0.5) {
            suppressFullBookScrollTracking(250);
            viewport.scrollLeft += dx;
          }
        } else {
          const dy = anchorAfter.top - anchorBefore.top;
          if (Math.abs(dy) > 0.5) {
            suppressFullBookScrollTracking(250);
            viewport.scrollTop += dy;
          }
        }
      }
    }
    return chapter;
  })()
    .catch(() => null)
    .finally(() => {
      fullBookLoadingChapters.delete(chapterIndex);
    });

  fullBookLoadingChapters.set(chapterIndex, prom);
  return prom;
}

async function startFullBookBackgroundHydration(bookId, centerIdx, totalCount, session) {
  const order = [];
  for (let i = centerIdx + 1; i < totalCount; i++) order.push(i);
  for (let i = centerIdx - 1; i >= 0; i--) order.push(i);
  for (const chIdx of order) {
    if (session !== fullBookSessionNonce) return;
    if (!fullBookLoadedChapters.has(chIdx)) {
      await hydrateFullBookChapter(bookId, chIdx, session);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
}

async function setActiveFullBookChapter(chapterIndex) {
  if (!state.currentBook || !isFullBookMode()) return;
  const bookId = state.currentBook.id;
  const total = state.currentBook.chapters?.length || state.currentChapter?.total_chapters || 1;
  const loaded = fullBookLoadedChapters.get(chapterIndex);
  const meta = (state.currentBook.chapters || []).find((c) => c.chapter_index === chapterIndex);
  const nextTitle = loaded?.title || meta?.title || `Section ${chapterIndex + 1}`;
  const changed = !state.currentChapter || state.currentChapter.chapter_index !== chapterIndex;

  state.currentChapter = loaded || {
    book_id: bookId,
    chapter_index: chapterIndex,
    title: nextTitle,
    total_chapters: total,
  };
  history.replaceState(null, "", `#book/${bookId}/${chapterIndex}`);
  updateNavControls();
  if (changed) {
    await loadChapterGrammarThreads(bookId, chapterIndex);
    if (onChapterOpenedCb) onChapterOpenedCb();
  }
}

function detectActiveFullBookChapter() {
  if (!isFullBookMode() || readerView.hidden || !state.currentBook) return;
  if (Date.now() < suppressFullBookScrollUntil) return;
  const sections = [...contentEl.querySelectorAll(".book-chapter-section")];
  if (!sections.length) return;
  const vpRect = viewport.getBoundingClientRect();
  const vertical = state.settings.reading_mode === "vertical";

  let activeIdx = Number(sections[0].dataset.chapterIndex || 0);
  if (vertical) {
    const anchorX = vpRect.right - 80;
    for (const sec of sections) {
      const r = sec.getBoundingClientRect();
      if (r.right >= anchorX) {
        activeIdx = Number(sec.dataset.chapterIndex);
      } else {
        break;
      }
    }
  } else {
    const anchorY = vpRect.top + 80;
    for (const sec of sections) {
      const r = sec.getBoundingClientRect();
      if (r.top <= anchorY) {
        activeIdx = Number(sec.dataset.chapterIndex);
      } else {
        break;
      }
    }
  }

  if (!state.currentChapter || state.currentChapter.chapter_index !== activeIdx) {
    setActiveFullBookChapter(activeIdx);
  }
}

async function openFullBook(
  bookId,
  targetChapterIndex = 0,
  restoreScrollRatio = 0,
  anchorSent = null
) {
  teardownFullBookState();
  suppressFullBookScrollTracking(650);
  const session = fullBookSessionNonce;
  const chapters = state.currentBook?.chapters || [];
  const total = Math.max(1, chapters.length);
  const clampedIdx = Math.max(0, Math.min(total - 1, Number(targetChapterIndex) || 0));

  contentEl.replaceChildren();
  contentEl.dataset.fullBookId = String(bookId);
  footerNav.hidden = true;

  const sections = [];
  for (let i = 0; i < total; i++) {
    const chMeta = chapters[i] || { chapter_index: i, title: `Section ${i + 1}` };
    const sec = document.createElement("section");
    sec.className = "book-chapter-section";
    sec.dataset.chapterIndex = String(chMeta.chapter_index);
    sec.dataset.loaded = "false";

    if (i > 0) {
      const divider = document.createElement("div");
      divider.className = "book-chapter-divider";
      divider.textContent = `${chMeta.chapter_index + 1}. ${chMeta.title}`;
      sec.appendChild(divider);
    }

    const body = document.createElement("div");
    body.className = "book-chapter-body";
    const ph = document.createElement("div");
    ph.className = "book-chapter-placeholder";
    ph.textContent = `Loading ${chMeta.title}…`;
    body.appendChild(ph);
    sec.appendChild(body);
    contentEl.appendChild(sec);
    sections.push(sec);
  }

  const chapter = await hydrateFullBookChapter(bookId, clampedIdx, session);
  if (session !== fullBookSessionNonce) return;
  if (!chapter) {
    contentEl.replaceChildren();
    const alert = document.createElement("div");
    alert.className = "inline-alert";
    alert.textContent = "Could not load book chapters.";
    contentEl.appendChild(alert);
    return;
  }

  state.currentChapter = chapter;
  history.replaceState(null, "", `#book/${bookId}/${chapter.chapter_index}`);
  await loadChapterGrammarThreads(bookId, clampedIdx);
  updateNavControls();
  if (onChapterOpenedCb) onChapterOpenedCb();

  const applyInitialPosition = () => {
    suppressFullBookScrollTracking(450);
    if (!(anchorSent && scrollToAnchorSentence(anchorSent, clampedIdx))) {
      setScrollRatio(restoreScrollRatio, clampedIdx);
    }
  };
  applyInitialPosition();

  requestAnimationFrame(() => {
    if (session !== fullBookSessionNonce) return;
    applyInitialPosition();
    lastStableReaderAnchor = captureReaderAnchor();
    fullBookObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const chIdx = Number(entry.target.dataset.chapterIndex);
          if (!Number.isNaN(chIdx)) {
            hydrateFullBookChapter(bookId, chIdx, session);
          }
        }
      },
      { root: viewport, rootMargin: "1600px 0px" }
    );
    for (const s of sections) {
      fullBookObserver.observe(s);
    }
    startFullBookBackgroundHydration(bookId, clampedIdx, total, session);
  });
  lastProgressSavedMs = Date.now();
  await flushProgress(false);
}

export async function openChapter(
  bookId,
  chapterIndex,
  restoreScrollRatio = 0,
  anchorSent = null
) {
  closeLookup();
  hideSelectionTooltip();

  if (isFullBookMode()) {
    const existingSection = contentEl.querySelector(
      `.book-chapter-section[data-chapter-index="${chapterIndex}"]`
    );
    if (contentEl.dataset.fullBookId === String(bookId) && existingSection) {
      suppressFullBookScrollTracking(600);
      await hydrateFullBookChapter(bookId, chapterIndex, fullBookSessionNonce);
      await setActiveFullBookChapter(chapterIndex);
      const applyJumpPosition = () => {
        suppressFullBookScrollTracking(400);
        if (!(anchorSent && scrollToAnchorSentence(anchorSent, chapterIndex))) {
          setScrollRatio(restoreScrollRatio, chapterIndex);
        }
      };
      applyJumpPosition();
      requestAnimationFrame(() => {
        applyJumpPosition();
        lastStableReaderAnchor = captureReaderAnchor();
      });
      lastProgressSavedMs = Date.now();
      await flushProgress(false);
      return;
    }
    await openFullBook(bookId, chapterIndex, restoreScrollRatio, anchorSent);
    return;
  }

  teardownFullBookState();
  delete contentEl.dataset.fullBookId;
  contentEl.innerHTML = '<p class="loading-line">Loading chapter…</p>';
  footerNav.hidden = true;

  let chapter;
  try {
    chapter = await api.getChapter(bookId, chapterIndex);
  } catch (err) {
    contentEl.replaceChildren();
    const alert = document.createElement("div");
    alert.className = "inline-alert";
    alert.textContent = `Could not load chapter: ${err.message}`;
    contentEl.appendChild(alert);
    return;
  }
  state.currentChapter = chapter;
  history.replaceState(null, "", `#book/${bookId}/${chapter.chapter_index}`);
  contentEl.innerHTML = chapter.html || "";

  applyTokenHighlights(
    chapter.trouble_keys || [],
    chapter.sticky_keys || []
  );
  applyChapterNoteHighlights(chapter.chapter_notes || []);
  await loadChapterGrammarThreads(bookId, chapterIndex);
  updateNavControls();
  if (onChapterOpenedCb) onChapterOpenedCb();

  requestAnimationFrame(() => {
    setScrollRatio(restoreScrollRatio);
    lastStableReaderAnchor = captureReaderAnchor();
  });
  lastProgressSavedMs = Date.now();
  await flushProgress(false);
}

export async function openBook(bookId, startChapter = 0, startScroll = 0) {
  const book = await api.getBook(bookId);
  if (book.media_type === "manga" && onOpenMangaCb) {
    return onOpenMangaCb(bookId, startChapter);
  }
  lastStableReaderAnchor = null;
  cancelPendingFullscreenRestore();
  teardownFullBookState();
  delete contentEl.dataset.fullBookId;
  state.currentBook = book;
  state.sessionStartedAt = new Date().toISOString();
  bookTitleEl.textContent = book.title;

  chapterSelect.replaceChildren();
  for (const ch of book.chapters || []) {
    const opt = document.createElement("option");
    opt.value = String(ch.chapter_index);
    opt.textContent = `${ch.chapter_index + 1}. ${ch.title}`;
    chapterSelect.appendChild(opt);
  }

  libraryView.hidden = true;
  if (mangaView) mangaView.hidden = true;
  document.documentElement.classList.remove("manga-fullscreen", "manga-fs-bars-open");
  dockGrammarDrawer(document.getElementById("reader-workspace"));
  readerView.hidden = false;
  closeGrammarDrawer();
  applyVisualSettings();
  syncReaderFullscreenUi();

  await openChapter(bookId, startChapter, startScroll);
}

async function persistVisualPref(updates) {
  Object.assign(state.settings, updates);
  applyVisualSettings();
  try {
    const saved = await api.updateSettings(updates);
    state.settings = { ...state.settings, ...saved };
  } catch {
    // keep optimistic UI update
  }
}

export function advanceChapter(delta) {
  if (!state.currentBook || !state.currentChapter) return;
  const nextIdx = state.currentChapter.chapter_index + delta;
  if (nextIdx >= 0 && nextIdx < state.currentChapter.total_chapters) {
    openChapter(state.currentBook.id, nextIdx, 0);
  }
}

export function scrollToHighlight({ noteId = null, sentId = null } = {}) {
  const marks =
    noteId != null
      ? [...contentEl.querySelectorAll(`mark.user-hl[data-note-id="${CSS.escape(String(noteId))}"]`)]
      : [];
  const flashTargets = marks.length
    ? marks
    : sentId
      ? [...contentEl.querySelectorAll(`.sent[data-sent-id="${CSS.escape(sentId)}"]`)]
      : [];
  if (!flashTargets.length) return;
  flashTargets[0].scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
  for (const el of flashTargets) {
    el.classList.remove("hl-jump-flash");
    void el.offsetWidth;
    el.classList.add("hl-jump-flash");
    setTimeout(() => el.classList.remove("hl-jump-flash"), 1600);
  }
}

export function scrollToSentence(sentId) {
  scrollToHighlight({ sentId });
}

export function initReader({
  onBackToLibrary,
  onChapterQuiz,
  onSaveNote,
  onChapterOpened,
  onOpenManga,
  onHighlightCreated,
}) {
  onBackLibraryCb = onBackToLibrary;
  onChapterQuizCb = onChapterQuiz;
  onSaveNoteCb = onSaveNote;
  onChapterOpenedCb = onChapterOpened;
  onOpenMangaCb = onOpenManga;
  onHighlightCreatedCb = onHighlightCreated;

  const btnChapterQuiz = document.getElementById("btn-chapter-quiz");
  btnChapterQuiz?.addEventListener("click", () => {
    if (onChapterQuizCb) onChapterQuizCb("chapter");
  });

  const btnDoneReading = document.getElementById("btn-done-reading");
  btnDoneReading?.addEventListener("click", async () => {
    await flushProgress(true);
    closeLookup();
    hideSelectionTooltip();
    if (onChapterQuizCb) onChapterQuizCb("session");
  });

  btnBack.addEventListener("click", async () => {
    await flushProgress(true);
    lastStableReaderAnchor = null;
    cancelPendingFullscreenRestore();
    teardownFullBookState();
    delete contentEl.dataset.fullBookId;
    if (isReaderFullscreenActive()) {
      await toggleReaderFullscreen(false);
    }
    closeLookup();
    closeTimerPopover();
    closeGrammarDrawer();
    hideSelectionTooltip();
    readerView.hidden = true;
    syncReaderFullscreenUi();
    if (onBackLibraryCb) onBackLibraryCb();
  });

  btnPrev.addEventListener("click", () => advanceChapter(-1));
  btnFooterPrev.addEventListener("click", () => advanceChapter(-1));
  btnNext.addEventListener("click", () => advanceChapter(1));
  btnFooterNext.addEventListener("click", () => advanceChapter(1));

  chapterSelect.addEventListener("change", () => {
    if (!state.currentBook) return;
    const idx = parseInt(chapterSelect.value, 10);
    if (!Number.isNaN(idx)) {
      openChapter(state.currentBook.id, idx, 0);
      chapterSelect.blur();
    }
  });

  btnWriting.addEventListener("click", async () => {
    const chapIdx = state.currentChapter?.chapter_index ?? 0;
    const anchorSent = findVisibleAnchorSentence(chapIdx);
    const ratio = getScrollRatio();
    const nextMode = state.settings.reading_mode === "vertical" ? "horizontal" : "vertical";
    await persistVisualPref({ reading_mode: nextMode });
    requestAnimationFrame(() => {
      if (!(anchorSent && scrollToAnchorSentence(anchorSent, chapIdx))) {
        setScrollRatio(ratio, chapIdx);
      }
    });
  });

  btnBookView?.addEventListener("click", async () => {
    const bookId = state.currentBook?.id;
    const chapIdx = state.currentChapter?.chapter_index ?? 0;
    const anchorSent = findVisibleAnchorSentence(chapIdx);
    const ratio = getScrollRatio();
    const nextView = isFullBookMode() ? "chapter" : "full";
    await persistVisualPref({ novel_view_mode: nextView });
    if (bookId != null) {
      teardownFullBookState();
      delete contentEl.dataset.fullBookId;
      await openChapter(bookId, chapIdx, ratio, anchorSent);
    }
  });

  btnReaderFullscreen?.addEventListener("click", () => toggleReaderFullscreen());

  readerFsHoverZone?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!isReaderFullscreenActive()) return;
    setReaderFullscreenBarsOpen(!document.documentElement.classList.contains("reader-fs-bars-open"));
  });

  document.addEventListener("fullscreenchange", () => {
    const snap = pendingFullscreenRestore || lastStableReaderAnchor;
    if (!document.fullscreenElement) pseudoReaderFullscreen = false;
    syncReaderFullscreenUi();
    if (!readerView.hidden && snap) {
      scheduleFullscreenRestore(snap);
    }
  });

  btnFurigana.addEventListener("click", () => {
    const cur = state.settings.furigana_mode || "all";
    const next = FURIGANA_MODES[(FURIGANA_MODES.indexOf(cur) + 1) % FURIGANA_MODES.length];
    persistVisualPref({ furigana_mode: next });
  });

  const cycleTheme = () => {
    const cur = state.settings.theme || "paper";
    const next = THEME_MODES[(THEME_MODES.indexOf(cur) + 1) % THEME_MODES.length];
    persistVisualPref({ theme: next });
  };
  btnTheme.addEventListener("click", cycleTheme);
  btnThemeLib?.addEventListener("click", cycleTheme);

  btnFontDown.addEventListener("click", () => {
    const cur = parseInt(state.settings.font_size || "20", 10) || 20;
    persistVisualPref({ font_size: String(Math.max(14, cur - 2)) });
  });

  btnFontUp.addEventListener("click", () => {
    const cur = parseInt(state.settings.font_size || "20", 10) || 20;
    persistVisualPref({ font_size: String(Math.min(32, cur + 2)) });
  });

  btnHighlights?.addEventListener("click", () => {
    const cur = normalizeMarksMode(state.settings.hide_annotations);
    const next = MARKS_MODES[(MARKS_MODES.indexOf(cur) + 1) % MARKS_MODES.length];
    if (next === "true") {
      closeLookup();
      closeGrammarDrawer();
      hideSelectionTooltip();
    }
    persistVisualPref({ hide_annotations: next });
  });

  // Delegated click: ? grammar button or word token
  contentEl.addEventListener("click", (e) => {
    state.lastActivityMs = Date.now();
    const askBtn = e.target.closest?.(".sent-ask-btn");
    if (askBtn) {
      e.stopPropagation();
      hideSelectionTooltip();
      closeLookup();
      const sentEl = askBtn.closest(".sent");
      const sentId = askBtn.dataset.sentId;
      if (sentEl && sentId) {
        openGrammarForSentence({
          sentId,
          sentenceText: extractCleanText(sentEl),
          targetText: "",
          chapterIndex: resolveChapterIndexFromNode(sentEl),
        });
      }
      return;
    }

    if (Date.now() < suppressSelectionClickUntil) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length >= 1) return;

    const tokEl = e.target.closest?.(".tok");
    if (tokEl) {
      hideSelectionTooltip();
      openWordLookup(tokEl);
    }
  });

  viewport.addEventListener("click", (e) => {
    if (readerView.hidden || !isReaderFullscreenActive()) return;
    if (e.target.closest?.(".tok, .sent-ask-btn, #selection-tooltip")) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length >= 1) return;
    const rect = viewport.getBoundingClientRect();
    if (e.clientY - rect.top <= 56) {
      setReaderFullscreenBarsOpen(!document.documentElement.classList.contains("reader-fs-bars-open"));
    } else if (document.documentElement.classList.contains("reader-fs-bars-open")) {
      setReaderFullscreenBarsOpen(false);
    }
  });

  // Passage selection bar for Look Up, Chat, Grammar, or saving quotes/notes (mouse + touch)
  let selDebounceTimer = null;
  let touchingTooltip = false;

  function inspectReaderSelection() {
    const inReader = !readerView.hidden;
    const inManga = mangaView && !mangaView.hidden;
    if (!inReader && !inManga) return;
    const activeContainer = inReader ? contentEl : mangaTokensEl;
    if (!activeContainer) return;

    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hideSelectionTooltip();
      return;
    }

    const range = sel.getRangeAt(0);
    if (
      !activeContainer.contains(range.startContainer) ||
      !activeContainer.contains(range.endContainer)
    ) {
      hideSelectionTooltip();
      return;
    }

    const cleanTarget = extractRangeCleanText(range);
    if (
      cleanTarget.length < 1 ||
      cleanTarget.length > 1500 ||
      /^[\s。、！？!?「」『』（）()【】・…—―\-]+$/.test(cleanTarget)
    ) {
      hideSelectionTooltip();
      return;
    }

    const startNode = range.startContainer;
    const startEl = startNode.nodeType === Node.ELEMENT_NODE ? startNode : startNode.parentElement;
    const common = range.commonAncestorContainer;
    const commonEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
    let intersectingSents = [];
    if (inReader && typeof range.intersectsNode === "function") {
      intersectingSents = [...contentEl.querySelectorAll(".sent")].filter((el) =>
        range.intersectsNode(el)
      );
    }
    let sentEl = commonEl?.closest?.(".sent") || startEl?.closest?.(".sent") || intersectingSents[0] || null;
    const resolvedSentId = inManga
      ? mangaTokensEl?.dataset.sentId || null
      : sentEl?.dataset.sentId || null;
    const sentenceContextText =
      intersectingSents.length > 1
        ? intersectingSents.map((el) => extractCleanText(el)).join(" ")
        : sentEl
          ? extractCleanText(sentEl)
          : cleanTarget;

    const touchedNoteIds = new Set();
    if (typeof range.intersectsNode === "function") {
      activeContainer.querySelectorAll("mark.user-hl[data-note-id]").forEach((m) => {
        if (range.intersectsNode(m)) {
          const id = Number(m.dataset.noteId);
          if (id) touchedNoteIds.add(id);
        }
      });
    }
    if (sentEl?.dataset.noteId) {
      const sid = Number(sentEl.dataset.noteId);
      if (sid) touchedNoteIds.add(sid);
    }

    suppressSelectionClickUntil = Date.now() + 250;
    const rect = range.getBoundingClientRect();
    const anchorRect = {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
    pendingSelection = {
      sentId: resolvedSentId,
      chapterIndex: inReader
        ? resolveChapterIndexFromNode(sentEl || startEl)
        : state.currentChapter?.chapter_index ?? null,
      sentenceText: sentenceContextText,
      targetText: cleanTarget,
      touchedNoteIds: [...touchedNoteIds],
      anchorRect,
    };

    btnSelLookup.hidden = cleanTarget.length > 40;
    if (btnSelTranslate) btnSelTranslate.hidden = cleanTarget.length > 800;
    btnSelChat.hidden = cleanTarget.length > 400;
    btnSelAskGrammar.hidden = !(sentEl && cleanTarget.length <= 200);
    btnSelSaveNote.hidden = false;

    if (isTouchOrNarrowViewport()) {
      selectionTooltip.classList.add("touch-docked");
      document.documentElement.classList.add("sel-tooltip-docked");
      selectionTooltip.style.left = "";
      selectionTooltip.style.top = "";
      selectionTooltip.hidden = false;
    } else {
      selectionTooltip.classList.remove("touch-docked");
      document.documentElement.classList.remove("sel-tooltip-docked");
      selectionTooltip.hidden = false;
      const tipRect = selectionTooltip.getBoundingClientRect();
      const left = Math.min(
        window.innerWidth - tipRect.width - 12,
        Math.max(12, rect.left + rect.width / 2 - tipRect.width / 2)
      );
      const top = Math.max(60, rect.top - tipRect.height - 8);
      selectionTooltip.style.left = `${Math.round(left)}px`;
      selectionTooltip.style.top = `${Math.round(top)}px`;
    }
  }

  selectionTooltip.addEventListener("pointerdown", () => {
    touchingTooltip = true;
    setTimeout(() => {
      touchingTooltip = false;
    }, 350);
  });
  selectionTooltip.addEventListener("mousedown", (e) => {
    e.preventDefault();
  });

  document.addEventListener("mouseup", (e) => {
    const inReader = !readerView.hidden;
    const inManga = mangaView && !mangaView.hidden;
    if (!inReader && !inManga) return;
    const activeContainer = inReader ? contentEl : mangaTokensEl;
    if (!activeContainer || !activeContainer.contains(e.target)) {
      if (!selectionTooltip.contains(e.target)) hideSelectionTooltip();
      return;
    }
    inspectReaderSelection();
  });

  document.addEventListener("selectionchange", () => {
    const inReader = !readerView.hidden;
    const inManga = mangaView && !mangaView.hidden;
    if (!inReader && !inManga) return;
    clearTimeout(selDebounceTimer);
    selDebounceTimer = setTimeout(() => {
      if (touchingTooltip) return;
      inspectReaderSelection();
    }, 160);
  });

  document.addEventListener("pointerdown", (e) => {
    if (selectionTooltip.hidden) return;
    if (selectionTooltip.contains(e.target)) return;
    const inReader = !readerView.hidden;
    const inManga = mangaView && !mangaView.hidden;
    const activeContainer = inReader ? contentEl : mangaTokensEl;
    if (activeContainer && !activeContainer.contains(e.target)) {
      hideSelectionTooltip();
    }
  });

  btnSelLookup.addEventListener("click", () => {
    if (!pendingSelection) return;
    const payload = { ...pendingSelection };
    hideSelectionTooltip();
    window.getSelection()?.removeAllRanges();
    openSelectionLookup({
      text: payload.targetText,
      sentId: payload.sentId,
      sentenceText: payload.sentenceText,
      anchorRect: payload.anchorRect,
      chapterIndex: payload.chapterIndex,
    });
  });

  btnSelTranslate?.addEventListener("click", () => {
    if (!pendingSelection) return;
    const payload = { ...pendingSelection };
    hideSelectionTooltip();
    window.getSelection()?.removeAllRanges();
    closeLookup();
    openGrammarForSentence({
      sentId: payload.sentId || "selection",
      sentenceText: payload.sentenceText,
      targetText: payload.targetText,
      autoAsk: true,
      mode: "translate",
      chapterIndex: payload.chapterIndex,
    });
  });

  btnSelChat.addEventListener("click", () => {
    if (!pendingSelection) return;
    const payload = { ...pendingSelection };
    hideSelectionTooltip();
    window.getSelection()?.removeAllRanges();
    closeLookup();
    openGrammarForSentence({
      sentId: payload.sentId || "selection",
      sentenceText: payload.sentenceText,
      targetText: payload.targetText,
      autoAsk: false,
      chapterIndex: payload.chapterIndex,
    });
  });

  btnSelSaveNote.addEventListener("click", () => {
    if (!pendingSelection || !onSaveNoteCb) return;
    const payload = { ...pendingSelection };
    hideSelectionTooltip();
    window.getSelection()?.removeAllRanges();
    closeLookup();
    onSaveNoteCb({
      bookId: state.currentBook?.id ?? null,
      chapterIndex: payload.chapterIndex ?? state.currentChapter?.chapter_index ?? null,
      sentId: payload.sentId,
      quoteText: payload.targetText,
      category: "quote",
    });
  });

  selectionTooltip.querySelectorAll(".sel-hl-swatches .hl-swatch-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!pendingSelection) return;
      const color = btn.dataset.color || "yellow";
      const payload = { ...pendingSelection };
      hideSelectionTooltip();
      window.getSelection()?.removeAllRanges();
      closeLookup();
      const bookId = state.currentBook?.id ?? null;
      const chapterIndex = payload.chapterIndex ?? state.currentChapter?.chapter_index ?? null;
      if (bookId == null || chapterIndex == null) return;
      try {
        await api.createNote({
          book_id: bookId,
          chapter_index: chapterIndex,
          sent_id: payload.sentId || null,
          quote_text: payload.targetText,
          note_text: "",
          category: "quote",
          color,
          replace_existing: true,
          target_note_ids: payload.touchedNoteIds || [],
        });
        if (onHighlightCreatedCb) onHighlightCreatedCb();
      } catch {
        // ignore transient create error
      }
    });
  });

  btnSelUnhighlight?.addEventListener("click", async () => {
    if (!pendingSelection) return;
    const payload = { ...pendingSelection };
    hideSelectionTooltip();
    window.getSelection()?.removeAllRanges();
    closeLookup();
    const bookId = state.currentBook?.id ?? null;
    const chapterIndex = payload.chapterIndex ?? state.currentChapter?.chapter_index ?? null;
    if (bookId == null || chapterIndex == null) return;
    try {
      await api.unhighlightNotes({
        book_id: bookId,
        chapter_index: chapterIndex,
        sent_id: payload.sentId || null,
        quote_text: payload.targetText,
        note_ids: payload.touchedNoteIds || [],
      });
      if (onHighlightCreatedCb) onHighlightCreatedCb();
    } catch {
      // ignore transient unhighlight error
    }
  });

  btnSelAskGrammar.addEventListener("click", () => {
    if (!pendingSelection || !pendingSelection.sentId) return;
    const payload = { ...pendingSelection };
    hideSelectionTooltip();
    window.getSelection()?.removeAllRanges();
    closeLookup();
    openGrammarForSentence(payload);
  });

  // Mouse wheel vertical->horizontal scroll mapping in vertical-rl mode
  viewport.addEventListener(
    "wheel",
    (e) => {
      cancelPendingFullscreenRestore();
      if (state.settings.reading_mode !== "vertical") return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        viewport.scrollLeft -= e.deltaY;
      }
    },
    { passive: false }
  );

  viewport.addEventListener(
    "touchstart",
    () => {
      cancelPendingFullscreenRestore();
    },
    { passive: true }
  );

  viewport.addEventListener("scroll", () => {
    scheduleProgressSave();
    if (Date.now() >= suppressFullBookScrollUntil && !pendingFullscreenRestore) {
      lastStableReaderAnchor = captureReaderAnchor();
    }
    if (isFullBookMode() && !fullBookScrollRaf) {
      fullBookScrollRaf = requestAnimationFrame(() => {
        fullBookScrollRaf = null;
        detectActiveFullBookChapter();
      });
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeLookup();
      hideSelectionTooltip();
      if (document.documentElement.classList.contains("reader-fs-bars-open")) {
        setReaderFullscreenBarsOpen(false);
        return;
      }
      if (!readerView.hidden && pseudoReaderFullscreen && !document.fullscreenElement) {
        toggleReaderFullscreen(false);
      }
      return;
    }
    if (readerView.hidden) return;
    if (
      !document.getElementById("quiz-modal").hidden ||
      !document.getElementById("trouble-modal").hidden ||
      !document.getElementById("notes-modal").hidden ||
      !document.getElementById("settings-modal").hidden
    ) return;
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "[") advanceChapter(-1);
    if (e.key === "]") advanceChapter(1);
    if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      toggleReaderFullscreen();
    }
    if (e.key === "h" || e.key === "H") {
      e.preventDefault();
      btnHighlights?.click();
    }
  });

  window.addEventListener("beforeunload", () => {
    flushProgress(true, { keepalive: true });
  });
  window.addEventListener("pagehide", () => {
    flushProgress(true, { keepalive: true });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushProgress(true, { keepalive: true });
    }
  });
}
