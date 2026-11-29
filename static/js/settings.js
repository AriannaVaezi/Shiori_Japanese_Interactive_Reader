/** Settings modal for switching between llama.cpp, Ollama, and Gemini API. */

import { api } from "./api.js";
import { state } from "./state.js";

const modal = document.getElementById("settings-modal");
const form = document.getElementById("settings-form");
const btnClose = document.getElementById("btn-close-settings");
const btnCancel = document.getElementById("btn-cancel-settings");
const btnSave = document.getElementById("btn-save-settings");

const llamacppFields = document.getElementById("settings-llamacpp-fields");
const ollamaFields = document.getElementById("settings-ollama-fields");
const geminiFields = document.getElementById("settings-gemini-fields");
const offFields = document.getElementById("settings-off-fields");

const inputLlamaUrl = document.getElementById("input-llamacpp-url");
const btnRefreshLlama = document.getElementById("btn-refresh-llamacpp");
const selectLlamaModel = document.getElementById("select-llamacpp-model");
const llamacppHint = document.getElementById("llamacpp-model-hint");
const inputLlamaModelPath = document.getElementById("input-llamacpp-model-path");
const chkLlamaAutostart = document.getElementById("chk-llamacpp-autostart");
const inputLlamaKey = document.getElementById("input-llamacpp-key");
const btnClearLlamaKey = document.getElementById("btn-clear-llamacpp-key");
const llamacppKeyHint = document.getElementById("llamacpp-key-hint");

const inputOllamaUrl = document.getElementById("input-ollama-url");
const btnRefreshOllama = document.getElementById("btn-refresh-ollama");
const selectOllamaModel = document.getElementById("select-ollama-model");
const ollamaHint = document.getElementById("ollama-model-hint");

const inputGeminiKey = document.getElementById("input-gemini-key");
const btnClearGeminiKey = document.getElementById("btn-clear-gemini-key");
const geminiKeyHint = document.getElementById("gemini-key-hint");
const selectGeminiModel = document.getElementById("select-gemini-model");

const btnTest = document.getElementById("btn-test-llm");
const testResult = document.getElementById("llm-test-result");
const inputSyncSavePath = document.getElementById("input-sync-save-path");
const chkSyncIncludeOcr = document.getElementById("chk-sync-include-ocr");
const btnSyncExport = document.getElementById("btn-sync-export");
const btnSyncImport = document.getElementById("btn-sync-import");
const inputSyncFile = document.getElementById("input-sync-file");
const btnSyncNow = document.getElementById("btn-sync-now");
const syncStatusHint = document.getElementById("sync-status-hint");

let clearGeminiFlag = false;
let clearLlamaKeyFlag = false;
let onDataSyncedCb = null;

function getSelectedProvider() {
  const checked = form.querySelector('input[name="llm_provider"]:checked');
  return checked ? checked.value : "llamacpp";
}

function setSelectedProvider(provider) {
  const target = ["llamacpp", "ollama", "gemini", "off"].includes(provider) ? provider : "llamacpp";
  form.querySelectorAll('input[name="llm_provider"]').forEach((r) => {
    r.checked = r.value === target;
  });
  llamacppFields.hidden = target !== "llamacpp";
  ollamaFields.hidden = target !== "ollama";
  geminiFields.hidden = target !== "gemini";
  if (offFields) offFields.hidden = target !== "off";
  if (btnTest) btnTest.hidden = target === "off";
}

function populateSelect(selectEl, models, suggested, selectedModel, autoLabel) {
  selectEl.replaceChildren();
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = autoLabel;
  selectEl.appendChild(autoOpt);

  for (const m of models || []) {
    const opt = document.createElement("option");
    opt.value = m;
    opt.textContent = m === suggested ? `${m} (suggested)` : m;
    selectEl.appendChild(opt);
  }

  if (selectedModel) {
    if (![...selectEl.options].some((o) => o.value === selectedModel)) {
      const opt = document.createElement("option");
      opt.value = selectedModel;
      opt.textContent = `${selectedModel} (saved)`;
      selectEl.appendChild(opt);
    }
    selectEl.value = selectedModel;
  }
}

async function refreshLlamaCppModels(url, selectedModel) {
  populateSelect(selectLlamaModel, [], null, selectedModel, "Auto / server default");
  try {
    const res = await api.getLlamaCppModels(url);
    if (!res.reachable) {
      llamacppHint.textContent = `llama.cpp not reachable at ${res.url}. Run: llama-server -hf Qwen/Qwen3-8B-GGUF:Q4_K_M --port 8080 -ngl 99`;
      return;
    }
    populateSelect(
      selectLlamaModel,
      res.models,
      res.suggested,
      selectedModel,
      "Auto / server default"
    );
    llamacppHint.textContent = res.models?.length
      ? `Connected: ${res.models.length} model(s) loaded (${res.models[0]}).`
      : "Server reachable (using loaded default model).";
  } catch (err) {
    llamacppHint.textContent = `Could not reach llama.cpp: ${err.message}`;
  }
}

async function refreshOllamaModels(url, selectedModel) {
  populateSelect(selectOllamaModel, [], null, selectedModel, "Auto-detect best local model");
  try {
    const res = await api.getOllamaModels(url);
    if (!res.reachable) {
      ollamaHint.textContent = `Ollama not reachable at ${res.url}. Start Ollama or switch to llama.cpp / Gemini API.`;
      return;
    }
    populateSelect(
      selectOllamaModel,
      res.models,
      res.suggested,
      selectedModel,
      "Auto-detect best local model"
    );
    ollamaHint.textContent = res.models?.length
      ? `${res.models.length} local model(s) detected.`
      : "Ollama is running, but no models are installed yet. Run e.g. `ollama pull qwen3:8b`.";
  } catch (err) {
    ollamaHint.textContent = `Failed to list models: ${err.message}`;
  }
}

export async function openSettingsModal() {
  clearGeminiFlag = false;
  clearLlamaKeyFlag = false;
  testResult.textContent = "";
  testResult.className = "test-result";

  try {
    const latest = await api.getSettings();
    state.settings = { ...state.settings, ...latest };
  } catch {
    // use cached state
  }

  const s = state.settings;
  setSelectedProvider(s.llm_provider);

  inputLlamaUrl.value = s.llamacpp_url || "http://127.0.0.1:8080";
  inputLlamaModelPath.value = s.llamacpp_model_path || "";
  chkLlamaAutostart.checked = s.llamacpp_autostart !== "false";
  inputLlamaKey.value = "";
  if (s.has_llamacpp_key) {
    llamacppKeyHint.textContent = `Saved token: ${s.llamacpp_api_key_masked} (leave blank to keep)`;
    btnClearLlamaKey.hidden = false;
  } else {
    llamacppKeyHint.textContent = "Leave blank unless your llama-server uses --api-key.";
    btnClearLlamaKey.hidden = true;
  }

  inputOllamaUrl.value = s.ollama_url || "http://localhost:11434";
  inputGeminiKey.value = "";
  selectGeminiModel.value = s.gemini_model || "gemini-2.5-flash";

  if (s.has_gemini_key) {
    geminiKeyHint.textContent = `Saved key: ${s.gemini_api_key_masked} (leave blank to keep current key)`;
    btnClearGeminiKey.hidden = false;
  } else {
    geminiKeyHint.textContent = "Get an API key from Google AI Studio (aistudio.google.com).";
    btnClearGeminiKey.hidden = true;
  }

  populateSelect(selectLlamaModel, [], null, s.llamacpp_model || "", "Auto / server default");
  populateSelect(selectOllamaModel, [], null, s.ollama_model || "", "Auto-detect best local model");

  if (inputSyncSavePath) inputSyncSavePath.value = s.sync_save_path || "";
  if (chkSyncIncludeOcr) chkSyncIncludeOcr.checked = s.sync_include_ocr === "true";
  if (syncStatusHint) {
    syncStatusHint.className = "field-hint";
    syncStatusHint.textContent = "Loading sync status…";
    api
      .getSyncStatus()
      .then((st) => {
        const c = st.counts || {};
        const fileNote = st.sync_save_path
          ? st.sync_file_exists
            ? `Shared file connected (${st.sync_save_path})`
            : `Will create ${st.sync_save_path} on sync`
          : "Use Export/Import anytime, or set a shared shiori_save.json path";
        syncStatusHint.textContent = `${fileNote} · ${c.books || 0} books, ${c.notes || 0} notes, ${c.grammar_threads || 0} Q&A, ${c.dict_cache || 0} cached words.`;
      })
      .catch(() => {
        syncStatusHint.textContent = "Export or import your portable save file across devices.";
      });
  }

  modal.hidden = false;
  if (s.llm_provider === "ollama") {
    await refreshOllamaModels(inputOllamaUrl.value, s.ollama_model || "");
  } else if (s.llm_provider === "llamacpp") {
    await refreshLlamaCppModels(inputLlamaUrl.value, s.llamacpp_model || "");
  }
}

export function closeSettingsModal() {
  modal.hidden = true;
}

export function initSettings({ onSettingsSaved = null, onDataSynced = null } = {}) {
  onDataSyncedCb = onDataSynced;
  form.querySelectorAll('input[name="llm_provider"]').forEach((radio) => {
    radio.addEventListener("change", () => {
      const p = getSelectedProvider();
      setSelectedProvider(p);
      if (p === "llamacpp") {
        refreshLlamaCppModels(inputLlamaUrl.value.trim(), selectLlamaModel.value);
      } else if (p === "ollama") {
        refreshOllamaModels(inputOllamaUrl.value.trim(), selectOllamaModel.value);
      }
    });
  });

  btnRefreshLlama.addEventListener("click", () => {
    refreshLlamaCppModels(inputLlamaUrl.value.trim(), selectLlamaModel.value);
  });

  btnClearLlamaKey.addEventListener("click", () => {
    clearLlamaKeyFlag = true;
    inputLlamaKey.value = "";
    btnClearLlamaKey.hidden = true;
    llamacppKeyHint.textContent = "Token will be cleared on Save.";
  });

  btnRefreshOllama.addEventListener("click", () => {
    refreshOllamaModels(inputOllamaUrl.value.trim(), selectOllamaModel.value);
  });

  btnClearGeminiKey.addEventListener("click", () => {
    clearGeminiFlag = true;
    inputGeminiKey.value = "";
    btnClearGeminiKey.hidden = true;
    geminiKeyHint.textContent = "Key will be cleared on Save.";
  });

  btnTest.addEventListener("click", async () => {
    btnTest.disabled = true;
    testResult.className = "test-result";
    const selectedProvider = getSelectedProvider();
    testResult.textContent =
      selectedProvider === "llamacpp"
        ? "Starting llama.cpp (if needed) & testing connection…"
        : "Testing connection…";
    try {
      const payload = {
        llm_provider: selectedProvider,
        llamacpp_url: inputLlamaUrl.value.trim(),
        llamacpp_model: selectLlamaModel.value,
        ollama_url: inputOllamaUrl.value.trim(),
        ollama_model: selectOllamaModel.value,
        gemini_model: selectGeminiModel.value,
      };
      if (inputLlamaKey.value.trim()) {
        payload.llamacpp_api_key = inputLlamaKey.value.trim();
      }
      if (inputGeminiKey.value.trim()) {
        payload.gemini_api_key = inputGeminiKey.value.trim();
      }
      const res = await api.testLLM(payload);
      if (res.ok) {
        testResult.className = "test-result ok";
        testResult.textContent = `Connected (${res.provider}:${res.model}) -> "${res.sample}"`;
      } else {
        testResult.className = "test-result err";
        testResult.textContent = res.error || "Connection failed.";
      }
    } catch (err) {
      testResult.className = "test-result err";
      testResult.textContent = err.message;
    } finally {
      btnTest.disabled = false;
    }
  });

  btnSyncExport?.addEventListener("click", async () => {
    const includeOcr = chkSyncIncludeOcr?.checked ? "true" : "false";
    btnSyncExport.disabled = true;
    if (syncStatusHint) {
      syncStatusHint.className = "field-hint";
      syncStatusHint.textContent = "Exporting save file…";
    }
    try {
      const resp = await fetch(`/api/sync/export?include_ocr=${includeOcr}`);
      if (!resp.ok) {
        if (resp.status === 404) {
          throw new Error("Sync API not loaded yet — restart run.py and try again.");
        }
        let msg = `HTTP ${resp.status}`;
        try {
          const errData = await resp.json();
          if (errData?.detail) msg = String(errData.detail);
        } catch {
          // keep status message
        }
        throw new Error(msg);
      }
      if (window.ShioriAndroid && typeof window.ShioriAndroid.saveTextFile === "function") {
        const text = await resp.text();
        const savedPath = window.ShioriAndroid.saveTextFile("shiori_save.json", text);
        if (syncStatusHint) {
          syncStatusHint.className = "field-hint";
          syncStatusHint.textContent = savedPath
            ? `Saved portable save file to ${savedPath}`
            : "Saved portable save file (shiori_save.json).";
        }
      } else {
        const blob = await resp.blob();
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download = "shiori_save.json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
        if (syncStatusHint) {
          syncStatusHint.className = "field-hint";
          syncStatusHint.textContent = "Downloaded portable save file (shiori_save.json).";
        }
      }
    } catch (err) {
      if (syncStatusHint) {
        syncStatusHint.className = "test-result err";
        syncStatusHint.textContent = `Export failed: ${err.message}`;
      }
    } finally {
      btnSyncExport.disabled = false;
    }
  });

  btnSyncImport?.addEventListener("click", () => {
    inputSyncFile?.click();
  });

  inputSyncFile?.addEventListener("change", async () => {
    const file = inputSyncFile.files?.[0];
    inputSyncFile.value = "";
    if (!file) return;
    if (syncStatusHint) {
      syncStatusHint.className = "field-hint";
      syncStatusHint.textContent = "Merging save file…";
    }
    try {
      const parsed = JSON.parse(await file.text());
      const res = await api.importSave(parsed, true);
      const s = res.imported || {};
      if (syncStatusHint) {
        syncStatusHint.textContent = `Merged ${s.books_matched || 0} book(s), +${s.notes_added || 0} notes (${s.notes_updated || 0} updated), ${s.progress_updated || 0} progress, ${s.grammar_merged || 0} Q&A.`;
      }
      if (onDataSyncedCb) await onDataSyncedCb();
    } catch (err) {
      if (syncStatusHint) {
        syncStatusHint.className = "test-result err";
        syncStatusHint.textContent = `Import failed: ${err.message}`;
      }
    }
  });

  btnSyncNow?.addEventListener("click", async () => {
    btnSyncNow.disabled = true;
    if (syncStatusHint) {
      syncStatusHint.className = "field-hint";
      syncStatusHint.textContent = "Syncing shared save file…";
    }
    try {
      const res = await api.syncNow({
        path: inputSyncSavePath?.value.trim() || null,
        include_ocr: Boolean(chkSyncIncludeOcr?.checked),
        apply_preferences: true,
      });
      const imp = res.imported;
      if (syncStatusHint) {
        syncStatusHint.textContent = imp
          ? `Synced ${res.path}: ${imp.books_matched || 0} books matched, +${imp.notes_added || 0} notes merged.`
          : `Saved portable snapshot to ${res.path}.`;
      }
      if (onDataSyncedCb) await onDataSyncedCb();
    } catch (err) {
      if (syncStatusHint) {
        syncStatusHint.className = "test-result err";
        syncStatusHint.textContent = `Sync failed: ${err.message}`;
      }
    } finally {
      btnSyncNow.disabled = false;
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    btnSave.disabled = true;
    const selectedProvider = getSelectedProvider();
    btnSave.textContent =
      selectedProvider === "llamacpp" ? "Saving & starting llama.cpp…" : "Saving…";
    try {
      const payload = {
        llm_provider: selectedProvider,
        llamacpp_url: inputLlamaUrl.value.trim() || "http://127.0.0.1:8080",
        llamacpp_model: selectLlamaModel.value,
        llamacpp_model_path: inputLlamaModelPath.value.trim(),
        llamacpp_autostart: chkLlamaAutostart.checked ? "true" : "false",
        clear_llamacpp_key: clearLlamaKeyFlag,
        ollama_url: inputOllamaUrl.value.trim() || "http://localhost:11434",
        ollama_model: selectOllamaModel.value,
        gemini_model: selectGeminiModel.value,
        clear_gemini_key: clearGeminiFlag,
        sync_save_path: inputSyncSavePath?.value.trim() || "",
        sync_include_ocr: chkSyncIncludeOcr?.checked ? "true" : "false",
      };
      if (inputLlamaKey.value.trim()) {
        payload.llamacpp_api_key = inputLlamaKey.value.trim();
      }
      if (inputGeminiKey.value.trim()) {
        payload.gemini_api_key = inputGeminiKey.value.trim();
      }
      const saved = await api.updateSettings(payload);
      state.settings = { ...state.settings, ...saved };
      closeSettingsModal();
      if (onSettingsSaved) onSettingsSaved(saved);
    } catch (err) {
      testResult.className = "test-result err";
      testResult.textContent = `Could not save: ${err.message}`;
    } finally {
      btnSave.disabled = false;
      btnSave.textContent = "Save Settings";
    }
  });

  btnClose.addEventListener("click", closeSettingsModal);
  btnCancel.addEventListener("click", closeSettingsModal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeSettingsModal();
  });
}
