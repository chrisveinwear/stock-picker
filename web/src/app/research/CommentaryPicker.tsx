"use client";
import { useCallback, useEffect, useState } from "react";
import { defaults, preferenceKey, readOptions, type CommentaryOptions, type ModelCatalog, type ModelTestResult } from "./model-options";

export default function CommentaryPicker() {
  const [capText, setCapText] = useState("");
  const [settings, setSettings] = useState(defaults);
  const [catalog, setCatalog] = useState<ModelCatalog>({ models: [], status: [] });
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<ModelTestResult | null>(null);
  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      const response = await fetch("/api/research/models/test", { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setTest(await response.json());
    } catch (error) {
      setTest({ ok: false, attempts: [], status: `Test request failed (${error instanceof Error ? error.message : String(error)}).` });
    } finally { setTesting(false); }
  }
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
      <button type="button" disabled={testing || loading || settings.model === "off"} onClick={runTest} className="text-zinc-300 underline"
        title="Send one tiny prompt to the selected model and show the raw result">{testing ? "Testing…" : "Test model"}</button>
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
    {test && <div role="status" aria-label="Commentary model test result" className="space-y-1 rounded border border-zinc-800 p-2 text-xs">
      <p className={test.ok ? "text-emerald-400" : "text-amber-400"}>{test.ok ? "Model works." : test.status ?? "Every model tried failed."}</p>
      {test.hint && <p className="font-medium text-amber-300">{test.hint}</p>}
      {test.attempts.map(a => <div key={a.model}>
        <p className={a.ok ? "text-zinc-300" : "text-zinc-400"}>{a.label} ({a.model}) · {(a.ms / 1000).toFixed(1)}s · {a.ok ? `replied "${a.text}"` : a.error}</p>
        {!a.ok && a.hint && a.hint !== test.hint && <p className="text-amber-300">{a.hint}</p>}
        {a.raw && <details><summary className="cursor-pointer text-zinc-500">Raw output</summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all text-zinc-500">{a.raw}</pre></details>}
      </div>)}
    </div>}
    {!!catalog.status.length && <p role="status" className="text-xs text-zinc-400">{catalog.status.join(" ")}</p>}
  </section>;
}
