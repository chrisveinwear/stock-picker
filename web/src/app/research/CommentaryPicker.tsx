"use client";
import { useCallback, useEffect, useState } from "react";
import { defaults, preferenceKey, readOptions, type CommentaryOptions, type ModelCatalog } from "./model-options";

export default function CommentaryPicker() {
  const [capText, setCapText] = useState("");
  const [settings, setSettings] = useState(defaults);
  const [catalog, setCatalog] = useState<ModelCatalog>({ models: [], status: [] });
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/research/models", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setCatalog(await response.json());
    } catch { setCatalog({ models: [], status: ["Could not load models. Try refreshing."] }); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => {
    const saved = readOptions();
    setSettings(saved);
    setCapText(saved.capUsd > 0 ? String(saved.capUsd) : "");
    void refresh();
  }, [refresh]);

  function save(value: CommentaryOptions) {
    setSettings(value);
    localStorage.setItem(preferenceKey, JSON.stringify(value));
  }
  const paidEnabled = settings.allowPaid && settings.capUsd > 0;
  const recommended = catalog.models.find(m => !m.input && !m.output);
  const selectStyle = "rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-zinc-100";
  return <section aria-label="Research commentary settings" className="space-y-2 rounded-lg border border-zinc-800 p-4 text-sm">
    <div className="flex flex-wrap items-center gap-3">
      <label htmlFor="commentary-model" className="font-semibold">Research commentary</label>
      <select id="commentary-model" className={selectStyle} value={settings.model} onChange={e => save({ ...settings, model: e.target.value })}>
        <option value="auto">Auto · {recommended?.label ?? (loading ? "checking models…" : "no free model available")}</option>
        <option value="off">Off</option>
        {settings.model !== "auto" && settings.model !== "off" && !catalog.models.some(m => m.id === settings.model) &&
          <option value={settings.model} disabled>{settings.model} · unavailable</option>}
        {catalog.models.map(m => <option key={m.id} value={m.id} disabled={!!(m.input || m.output) && !paidEnabled}>
          {m.label} · {m.id.startsWith("ollama/") ? "Ollama local" : "OpenCode"} · {m.input || m.output ? `US$${m.input}/${m.output} per 1M input/output` : "Free"}
        </option>)}
      </select>
      <button type="button" disabled={loading} onClick={refresh} className="text-zinc-300 underline">{loading ? "Checking…" : "Refresh models"}</button>
    </div>
    <div className="flex flex-wrap items-center gap-3">
      <label><input type="checkbox" checked={settings.allowPaid} onChange={e => save({ ...settings, allowPaid: e.target.checked,
        model: e.target.checked ? settings.model : "auto" })}/> Allow paid models</label>
      {settings.allowPaid && <label>USD cap per report <input aria-label="USD cap per report" type="number" min="0" step="any" className={selectStyle + " w-24"}
        value={capText} placeholder="0.00" onChange={e => {
          setCapText(e.target.value);
          save({ ...settings, capUsd: Number(e.target.value) });
        }}/></label>}
    </div>
    <p className="text-xs text-zinc-400">The selected model writes the investment thesis for GOLD and a valuation summary for other reports. Auto tries local qwen3:4b first, then other available free models. Scheduled refreshes use free online models. OpenCode receives the report text when used for commentary.</p>
    {!!catalog.status.length && <p role="status" className="text-xs text-zinc-400">{catalog.status.join(" ")}</p>}
  </section>;
}
