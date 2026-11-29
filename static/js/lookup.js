/** Floating 2-step dictionary lookup popover (Monolingual J-J first -> optional English). */

import { api } from "./api.js";
import { extractCleanText, state } from "./state.js";

const popover = document.getElementById("lookup-popover");
const lemmaEl = document.getElementById("lookup-lemma");
const readingEl = document.getElementById("lookup-reading");
const surfaceNoteEl = document.getElementById("lookup-surface-note");
const posEl = document.getElementById("lookup-pos");
const btnRegen = document.getElementById("btn-lookup-regen");
const btnClose = document.getElementById("btn-lookup-close");

const jjLoading = document.getElementById("lookup-jj-loading");
const jjError = document.getElementById("lookup-jj-error");
const jjBody = document.getElementById("lookup-jj-body");
const jjDef = document.getElementById("lookup-jj-def");
const jjContext = document.getElementById("lookup-jj-context");
const jjExamples = document.getElementById("lookup-jj-examples");
const jjMeta = document.getElementById("lookup-jj-meta");

const btnRevealEn = document.getElementById("btn-reveal-en");
const enResults = document.getElementById("lookup-en-results");
const btnSaveNote = document.getElementById("btn-lookup-save-note");
const btnAskGrammar = document.getElementById("btn-lookup-ask-grammar");

let currentLookup = null;
let activeTokenEl = null;
let lookupNonce = 0;
let onAskGrammarCb = null;
let onSaveNoteCb = null;
let onLookupLoggedCb = null;

function clearActiveToken() {
  if (activeTokenEl) {
    activeTokenEl.classList.remove("active");
    activeTokenEl = null;
  }
}

export function closeLookup() {
  popover.hidden = true;
  currentLookup = null;
  clearActiveToken();
}

function positionPopover(anchorRect) {
  popover.hidden = false;
  if (window.innerWidth <= 768) {
    popover.style.left = "";
    popover.style.top = "";
    return;
  }
  const pad = 12;
  const popRect = popover.getBoundingClientRect();

  let left = anchorRect.left;
  if (left + popRect.width > window.innerWidth - pad) {
    left = window.innerWidth - popRect.width - pad;
  }
  if (left < pad) left = pad;

  let top = anchorRect.bottom + 10;
  if (top + popRect.height > window.innerHeight - pad) {
    const above = anchorRect.top - popRect.height - 10;
    if (above >= pad) {
      top = above;
    } else {
      top = Math.max(pad, window.innerHeight - popRect.height - pad);
    }
  }

  popover.style.left = `${Math.round(left)}px`;
  popover.style.top = `${Math.round(top)}px`;
}

function renderJJResult(data, anchorRect) {
  jjLoading.hidden = true;

  if (data.llm_unavailable || !data.jj) {
    jjBody.hidden = true;
    jjError.textContent =
      `${data.error || "Local/Cloud AI explanation unavailable."} ` +
      `You can configure llama.cpp, Ollama, or Gemini in Settings, or tap "英語を見る / Show English" below for instant offline JMdict definitions.`;
    jjError.hidden = false;
    if (anchorRect) positionPopover(anchorRect);
    return;
  }

  jjError.hidden = true;
  jjBody.hidden = false;
  const jj = data.jj;

  if (jj.part_of_speech) {
    posEl.textContent = jj.part_of_speech;
    posEl.hidden = false;
  }

  jjDef.textContent = jj.simple_definition || "";
  if (jj.context_note) {
    jjContext.textContent = jj.context_note;
    jjContext.hidden = false;
  } else {
    jjContext.hidden = true;
  }

  jjExamples.replaceChildren();
  for (const ex of jj.examples || []) {
    const li = document.createElement("li");
    li.textContent = ex.jp;
    if (ex.reading) {
      const rd = document.createElement("span");
      rd.className = "jj-ex-reading";
      rd.textContent = ex.reading;
      li.appendChild(rd);
    }
    jjExamples.appendChild(li);
  }

  const parts = [];
  if (data.provider && data.model) parts.push(`${data.provider}:${data.model}`);
  if (data.cached) parts.push("cached");
  jjMeta.textContent = parts.join(" · ");

  if (anchorRect) positionPopover(anchorRect);
}

function renderENResult(data, anchorRect) {
  enResults.replaceChildren();
  enResults.hidden = false;

  if (data.error && (!data.entries || !data.entries.length)) {
    const errBox = document.createElement("div");
    errBox.className = "inline-alert";
    errBox.textContent = data.error;
    enResults.appendChild(errBox);
    if (anchorRect) positionPopover(anchorRect);
    return;
  }

  if (!data.entries || !data.entries.length) {
    const p = document.createElement("p");
    p.className = "loading-line";
    p.textContent = `No offline JMdict entries found for "${data.lemma}".`;
    enResults.appendChild(p);
    if (anchorRect) positionPopover(anchorRect);
    return;
  }

  for (const entry of data.entries) {
    const wrap = document.createElement("div");
    const head = document.createElement("div");
    head.className = "en-entry-head";
    const k = entry.kanji?.length ? entry.kanji.join("・") : "";
    const r = entry.kana?.length ? entry.kana.join("・") : "";
    head.textContent = k && r ? `${k} 【${r}】` : k || r;
    wrap.appendChild(head);

    const ol = document.createElement("ol");
    ol.className = "en-senses";
    for (const sense of entry.senses || []) {
      const li = document.createElement("li");
      if (sense.pos?.length) {
        const posSpan = document.createElement("span");
        posSpan.className = "en-pos";
        posSpan.textContent = `[${sense.pos.slice(0, 2).join(", ")}]`;
        li.appendChild(posSpan);
      }
      li.appendChild(document.createTextNode((sense.glosses || []).join("; ")));
      ol.appendChild(li);
    }
    wrap.appendChild(ol);
    enResults.appendChild(wrap);
  }

  if (anchorRect) positionPopover(anchorRect);
}

function markChapterTokensTrouble(lemma, reading, sticky = false) {
  if (!lemma) return;
  document.querySelectorAll("#reader-content .tok, #manga-text-tokens .tok").forEach((el) => {
    if (el.dataset.lemma === lemma && (!reading || el.dataset.reading === reading)) {
      el.classList.add("trouble-word");
      if (sticky) el.classList.add("sticky-word");
    }
  });
}

async function revealEnglishLookup() {
  if (!currentLookup) return;
  btnRevealEn.disabled = true;
  btnRevealEn.textContent = "Loading JMdict…";
  try {
    const data = await api.lookupEN({
      lemma: currentLookup.lemma,
      norm_form: currentLookup.normForm,
      surface: currentLookup.surface,
      reading: currentLookup.reading,
      book_id: currentLookup.bookId,
      chapter_index: currentLookup.chapterIndex,
      sent_id: currentLookup.sentId,
      sentence_text: currentLookup.sentenceText,
    });
    btnRevealEn.hidden = true;
    renderENResult(data, currentLookup.anchorRect);
    markChapterTokensTrouble(currentLookup.lemma, currentLookup.reading, false);
    if (onLookupLoggedCb) onLookupLoggedCb();
  } catch (err) {
    btnRevealEn.disabled = false;
    btnRevealEn.textContent = "英語を見る / Show English";
    enResults.hidden = false;
    enResults.textContent = `Lookup error: ${err.message}`;
  }
}

async function fetchJJ(forceRegenerate = false) {
  if (!currentLookup) return;
  const nonce = ++lookupNonce;

  jjLoading.hidden = false;
  jjError.hidden = true;
  jjBody.hidden = true;
  positionPopover(currentLookup.anchorRect);

  try {
    const data = await api.lookupJJ({
      lemma: currentLookup.lemma,
      reading: currentLookup.reading,
      surface: currentLookup.surface,
      pos: currentLookup.pos,
      sentence_text: currentLookup.sentenceText,
      book_id: currentLookup.bookId,
      chapter_index: currentLookup.chapterIndex,
      sent_id: currentLookup.sentId,
      force_regenerate: forceRegenerate,
    });
    if (nonce !== lookupNonce || !currentLookup) return;
    if (!currentLookup.reading && data.reading) {
      currentLookup.reading = data.reading;
      readingEl.textContent = data.reading !== data.lemma ? `（${data.reading}）` : "";
    }
    renderJJResult(data, currentLookup.anchorRect);
    if (!data.llm_unavailable) {
      markChapterTokensTrouble(currentLookup.lemma, currentLookup.reading, false);
      if (onLookupLoggedCb) onLookupLoggedCb();
    }
  } catch (err) {
    if (nonce !== lookupNonce || !currentLookup) return;
    renderJJResult(
      { llm_unavailable: true, error: err.message, jj: null },
      currentLookup.anchorRect
    );
  }
}

export async function openWordLookup(tokenEl) {
  clearActiveToken();
  activeTokenEl = tokenEl;
  activeTokenEl.classList.add("active");

  const sentEl = tokenEl.closest(".sent");
  const sectionEl = tokenEl.closest(".book-chapter-section");
  const chapterIndex =
    sectionEl?.dataset.chapterIndex != null
      ? Number(sectionEl.dataset.chapterIndex)
      : state.currentChapter?.chapter_index ?? null;
  const lemma = tokenEl.dataset.lemma || tokenEl.textContent.trim();
  const normForm = tokenEl.dataset.norm || lemma;
  const surface = tokenEl.dataset.surface || tokenEl.textContent.trim();
  const reading = tokenEl.dataset.reading || "";
  const pos = tokenEl.dataset.pos || "";
  const sentId = sentEl?.dataset.sentId || null;
  const sentenceText = sentEl ? extractCleanText(sentEl) : "";
  const anchorRect = tokenEl.getBoundingClientRect();

  currentLookup = {
    lemma,
    normForm,
    surface,
    reading,
    pos,
    sentId,
    sentenceText,
    bookId: state.currentBook?.id ?? null,
    chapterIndex,
    anchorRect,
  };

  lemmaEl.textContent = lemma;
  readingEl.textContent = reading && reading !== lemma ? `（${reading}）` : "";
  if (surface && surface !== lemma) {
    surfaceNoteEl.textContent = `本文: ${surface}`;
    surfaceNoteEl.hidden = false;
  } else {
    surfaceNoteEl.hidden = true;
  }
  posEl.textContent = pos;
  posEl.hidden = !pos;

  // Reset Step 2 (English remains hidden until explicitly requested, unless AI is Off)
  btnRevealEn.hidden = false;
  btnRevealEn.disabled = false;
  btnRevealEn.textContent = "英語を見る / Show English";
  enResults.hidden = true;
  enResults.replaceChildren();
  btnRegen.hidden = false;

  if ((state.settings.llm_provider || "llamacpp").trim().toLowerCase() === "off") {
    jjLoading.hidden = true;
    jjBody.hidden = true;
    jjError.textContent = "AI is Off (battery saver) — showing offline JMdict.";
    jjError.hidden = false;
    btnRegen.hidden = true;
    await revealEnglishLookup();
    return;
  }

  await fetchJJ(false);
}

export async function openSelectionLookup({
  text,
  sentId = null,
  sentenceText = "",
  anchorRect,
  chapterIndex = null,
}) {
  const cleanText = (text || "").trim();
  if (!cleanText) return;
  clearActiveToken();

  currentLookup = {
    lemma: cleanText,
    normForm: cleanText,
    surface: cleanText,
    reading: "",
    pos: "",
    sentId,
    sentenceText,
    bookId: state.currentBook?.id ?? null,
    chapterIndex: chapterIndex ?? state.currentChapter?.chapter_index ?? null,
    anchorRect,
  };

  lemmaEl.textContent = cleanText;
  readingEl.textContent = "";
  surfaceNoteEl.hidden = true;
  posEl.hidden = true;

  btnRevealEn.hidden = false;
  btnRevealEn.disabled = false;
  btnRevealEn.textContent = "英語を見る / Show English";
  enResults.hidden = true;
  enResults.replaceChildren();
  btnRegen.hidden = false;

  if ((state.settings.llm_provider || "llamacpp").trim().toLowerCase() === "off") {
    jjLoading.hidden = true;
    jjBody.hidden = true;
    jjError.textContent = "AI is Off (battery saver) — showing offline JMdict.";
    jjError.hidden = false;
    btnRegen.hidden = true;
    await revealEnglishLookup();
    return;
  }

  await fetchJJ(false);
}

export function initLookup({ onAskGrammar, onSaveNote, onLookupLogged }) {
  onAskGrammarCb = onAskGrammar;
  onSaveNoteCb = onSaveNote;
  onLookupLoggedCb = onLookupLogged;

  btnClose.addEventListener("click", closeLookup);
  btnRegen.addEventListener("click", () => fetchJJ(true));

  btnRevealEn.addEventListener("click", revealEnglishLookup);

  btnSaveNote.addEventListener("click", () => {
    if (!currentLookup || !onSaveNoteCb) return;
    const { bookId, chapterIndex, sentId, sentenceText } = currentLookup;
    closeLookup();
    onSaveNoteCb({
      bookId,
      chapterIndex,
      sentId,
      quoteText: sentenceText,
      category: "expression",
    });
  });

  btnAskGrammar.addEventListener("click", () => {
    if (!currentLookup || !onAskGrammarCb) return;
    const { sentId, sentenceText, surface, chapterIndex } = currentLookup;
    closeLookup();
    if (sentId) {
      onAskGrammarCb({ sentId, sentenceText, targetText: surface, chapterIndex });
    }
  });

  document.addEventListener("pointerdown", (e) => {
    if (popover.hidden) return;
    if (popover.contains(e.target)) return;
    if (e.target.closest?.(".tok")) return;
    if (e.target.closest?.("#selection-tooltip")) return;
    closeLookup();
  });
}
