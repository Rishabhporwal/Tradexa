'use client';

import React, { useState } from 'react';
import {
  Bot,
  Sparkles,
  Key,
  Send,
  CheckCircle2,
  AlertCircle,
  X,
  Cpu,
  ShieldCheck,
  RefreshCw,
  LineChart,
  Copy,
  Plus,
} from 'lucide-react';
import type { AiIndicatorMeta } from '@/lib/aiIndicatorWorker';

interface AiCopilotModalProps {
  isOpen: boolean;
  onClose: () => void;
  symbol: string;
  /** Called ONLY on an explicit "Add to chart" click with a gate-passed indicator. */
  onAddToChart?: (meta: AiIndicatorMeta) => void;
}

interface IndicatorResult {
  ok: boolean;
  description?: string;
  pane?: 'overlay' | 'separate';
  style?: { kind: 'line' | 'circles' | 'histogram'; color: string };
  code?: string;
  dryRun?: { points: number; ms: number };
  stage?: string;
  error?: string;
  model?: string;
}

/** The rules bundle "Copy for AI" hands to any external assistant. */
const INDICATOR_RULES = [
  'You write chart-indicator functions for a stock research platform.',
  'The code is ONE JavaScript arrow function: (candles) => points[] where',
  '- candles: array of {time ("YYYY-MM-DD"), open, high, low, close, volume}.',
  '- points: one entry per candle: {time, value (number|null), color? ("#rrggbb")}; null = warm-up bar.',
  'PURE computation only: NO import/require/fetch/network/eval/Function()/DOM/process/timers/Date.now.',
  'Allowed: Math.*, Number.*, JSON.*, literals, loops, ordinary operators. Max 60 lines.',
].join('\n');

export function AiCopilotModal({ isOpen, onClose, symbol, onAddToChart }: AiCopilotModalProps) {
  const [mode, setMode] = useState<'research' | 'indicator'>('research');
  const [provider, setProvider] = useState<'gemini' | 'openai' | 'claude' | 'auto'>('auto');
  const [apiKey, setApiKey] = useState('');
  const [savedKey, setSavedKey] = useState(false);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [response, setResponse] = useState<any>(null);

  // ---- Indicator mode state ----
  const [indicatorPrompt, setIndicatorPrompt] = useState('');
  const [indicatorLoading, setIndicatorLoading] = useState(false);
  const [indicator, setIndicator] = useState<IndicatorResult | null>(null);
  const [indicatorError, setIndicatorError] = useState<string | null>(null);
  const [copiedForAi, setCopiedForAi] = useState(false);
  const [addedToChart, setAddedToChart] = useState(false);

  if (!isOpen) return null;

  const handleSaveKey = () => {
    if (apiKey.trim()) {
      localStorage.setItem('apex_ai_key', apiKey.trim());
      setSavedKey(true);
      setTimeout(() => setSavedKey(false), 2000);
    }
  };

  const handleRunAiResearch = async (customPrompt?: string) => {
    setLoading(true);
    setResponse(null);
    try {
      const storedKey = apiKey || localStorage.getItem('apex_ai_key') || '';
      const res = await fetch('/api/ai-research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol,
          apiKey: apiKey || storedKey || undefined,
          provider,
          query: customPrompt || query,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setResponse(data);
      } else {
        const j = await res.json().catch(() => ({}));
        setResponse({ deepAnalysis: `The research request failed (HTTP ${res.status}). ${j.error || ''}`.trim() });
      }
    } catch (err) {
      console.error('AI Research Error:', err);
      setResponse({ deepAnalysis: 'The research request could not reach the AI service.' });
    } finally {
      setLoading(false);
    }
  };

  // ---- Indicator generation: server gate (static scan + vm dry-run) runs first ----
  const handleGenerateIndicator = async (prompt?: string) => {
    const description = (prompt ?? indicatorPrompt).trim();
    if (!description) return;
    setIndicatorLoading(true);
    setIndicator(null);
    setIndicatorError(null);
    setAddedToChart(false);
    setCopiedForAi(false);
    try {
      const storedKey = apiKey || localStorage.getItem('apex_ai_key') || '';
      const res = await fetch('/api/ai-indicator', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description, apiKey: storedKey || undefined }),
      });
      const data = await res.json();
      if (res.status === 502 || res.status === 503) {
        setIndicatorError(data.error || 'The indicator service is unavailable.');
      } else if (data.ok) {
        setIndicator(data);
      } else {
        // Gate rejection or LLM failure — keep code so "Copy for AI" can fix it.
        setIndicator(data.code ? data : null);
        setIndicatorError(data.error || 'The indicator could not be generated.');
      }
    } catch {
      setIndicatorError('Could not reach the indicator service.');
    } finally {
      setIndicatorLoading(false);
    }
  };

  const handleAddToChart = () => {
    if (!indicator?.ok || !indicator.code || !onAddToChart) return;
    onAddToChart({
      code: indicator.code,
      description: indicator.description || 'AI indicator',
      pane: indicator.pane === 'separate' ? 'separate' : 'overlay',
      style: {
        kind: indicator.style?.kind === 'circles' || indicator.style?.kind === 'histogram' ? indicator.style.kind : 'line',
        color: indicator.style?.color || '#0052ff',
      },
    });
    setAddedToChart(true);
  };

  const handleCopyForAi = async () => {
    const bundle = [
      '== Indicator rules ==',
      INDICATOR_RULES,
      '== Request ==',
      indicatorPrompt || '(user request not captured)',
      '== Current code ==',
      indicator?.code || '(none yet)',
      indicator?.error ? `== Last error ==\n${indicator.error}` : '',
    ].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard.writeText(bundle);
      setCopiedForAi(true);
      setTimeout(() => setCopiedForAi(false), 2000);
    } catch {
      setCopiedForAi(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 font-sans">
      <div className="relative w-full max-w-3xl rounded-2xl border border-slate-300 bg-white shadow-2xl p-6 overflow-hidden max-h-[90vh] flex flex-col">
        {/* Glow */}
        <div className="absolute -top-24 -right-24 h-48 w-48 rounded-full bg-slate-100 blur-3xl pointer-events-none" />

        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-slate-200 pb-4 mb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Bot className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-lg font-bold text-slate-900">AI Financial Analyst & Model Configuration</h3>
                <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-mono font-semibold text-muted border border-line">
                  {symbol}
                </span>
              </div>
              <p className="text-xs text-muted font-mono">Connect LLMs (Gemini, GPT-4o, Claude) or use native quantitative engine</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-muted hover:bg-slate-50 hover:text-slate-900 transition"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Mode tabs */}
        <div className="flex items-center gap-1 bg-slate-50 p-1 rounded-xl border border-slate-200 mb-4 w-fit font-mono text-xs">
          <button
            onClick={() => setMode('research')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition ${mode === 'research' ? 'bg-white text-slate-900 font-bold shadow-sm' : 'text-muted hover:text-slate-900'}`}
          >
            <Sparkles className="h-3.5 w-3.5" /> Research
          </button>
          <button
            onClick={() => setMode('indicator')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg transition ${mode === 'indicator' ? 'bg-white text-slate-900 font-bold shadow-sm' : 'text-muted hover:text-slate-900'}`}
          >
            <LineChart className="h-3.5 w-3.5" /> Indicator
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-5 pr-1">
          {mode === 'research' ? (
            <>
              {/* Provider Selection */}
              <div className="space-y-2">
                <label className="text-xs font-mono font-semibold uppercase text-muted flex items-center gap-1.5">
                  <Cpu className="h-3.5 w-3.5 text-slate-500" /> Select Intelligence Model
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs">
                  {[
                    { id: 'auto', label: 'Auto (Recommended)', desc: 'Best available engine' },
                    { id: 'gemini', label: 'Google Gemini', desc: '1M+ token context (10-K)' },
                    { id: 'openai', label: 'OpenAI GPT-4o', desc: 'Deep financial logic' },
                    { id: 'claude', label: 'Claude 3.5 Sonnet', desc: 'Tabular statement audit' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      onClick={() => setProvider(m.id as any)}
                      className={`p-2.5 rounded-xl text-left border transition ${
                        provider === m.id
                          ? 'bg-blue-50 border-blue-200 text-accent shadow-sm'
                          : 'bg-white border-slate-200 text-muted hover:bg-slate-50'
                      }`}
                    >
                      <div className="font-bold text-slate-900 text-xs">{m.label}</div>
                      <div className="text-xs text-muted mt-0.5">{m.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* API Key Input */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2 font-mono text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-muted flex items-center gap-1.5 text-xs uppercase">
                    <Key className="h-3.5 w-3.5 text-amber-600" /> Optional Custom LLM API Key (Stored Locally)
                  </span>
                  <span className="text-xs text-emerald-600">Works without key via local engine</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    placeholder="Paste Gemini API Key, OpenAI API Key (or leave blank to use free native AI)..."
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    className="flex-1 bg-white border border-slate-200 rounded-lg px-3 py-2 text-slate-900 outline-none focus:border-accent"
                  />
                  <button
                    onClick={handleSaveKey}
                    className="px-3.5 py-2 rounded-lg bg-slate-50 hover:bg-slate-100 text-muted transition font-bold"
                  >
                    {savedKey ? 'Saved!' : 'Save'}
                  </button>
                </div>
              </div>

              {/* Quick Deep-Dive Prompt Chips */}
              <div className="space-y-1.5">
                <span className="text-xs font-mono text-muted uppercase">Quick Institutional Deep-Dives:</span>
                <div className="flex flex-wrap gap-1.5 font-mono text-xs">
                  {[
                    `Generate full institutional equity research thesis for ${symbol}`,
                    `Analyze key risk factors and competitive headwinds for ${symbol}`,
                    `Evaluate valuation multiple justification vs growth rate for ${symbol}`,
                    `Synthesize latest earnings call conference transcript for ${symbol}`,
                  ].map((chip, idx) => (
                    <button
                      key={idx}
                      onClick={() => {
                        setQuery(chip);
                        handleRunAiResearch(chip);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-blue-50 hover:text-accent text-muted border border-slate-300 text-xs transition text-left"
                    >
                      ⚡ {chip}
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Query Box */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder={`Ask AI financial analyst anything about ${symbol} (e.g. why did margin expand?)...`}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleRunAiResearch()}
                    className="flex-1 bg-white border border-slate-200 rounded-xl px-4 py-2.5 text-xs text-slate-900 outline-none focus:border-accent font-mono"
                  />
                  <button
                    onClick={() => handleRunAiResearch()}
                    disabled={loading}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white font-bold font-mono text-xs transition disabled:opacity-50 shrink-0"
                  >
                    {loading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                    <span>Analyze</span>
                  </button>
                </div>
              </div>

              {/* AI Output Response View */}
              {response && (
                <div className="p-4 rounded-xl bg-white border border-line space-y-3 font-sans">
                  <div className="flex items-center justify-between border-b border-slate-200 pb-2 font-mono text-xs">
                    <span className="flex items-center gap-1.5 text-slate-900 font-bold">
                      <Sparkles className="h-4 w-4" /> Powered by {response.providerUsed} ({response.model})
                    </span>
                    <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                      response.analystToneAssessment === 'BULLISH' ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-50 text-muted'
                    }`}>
                      Tone: {response.analystToneAssessment}
                    </span>
                  </div>

                  <div className="text-xs text-muted leading-relaxed whitespace-pre-line">
                    {response.deepAnalysis}
                  </div>

                  {response.growthDrivers?.length > 0 && (
                    <div className="pt-2 border-t border-slate-200">
                      <div className="text-xs font-mono font-bold text-emerald-600 uppercase mb-1">
                        Key Growth Catalysts
                      </div>
                      <ul className="space-y-1 text-xs text-muted">
                        {response.growthDrivers.map((d: string, i: number) => (
                          <li key={i} className="flex items-start gap-1.5">
                            <span className="text-emerald-600 font-bold">•</span>
                            <span>{d}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              {/* ---- INDICATOR MODE ---- */}
              <div className="space-y-2">
                <label className="text-xs font-mono font-semibold uppercase text-muted flex items-center gap-1.5">
                  <ShieldCheck className="h-3.5 w-3.5 text-violet-500" /> Describe an indicator in plain English
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="e.g. SMA 20 with green dots when close above it"
                    value={indicatorPrompt}
                    onChange={(e) => setIndicatorPrompt(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleGenerateIndicator()}
                    maxLength={500}
                    className="flex-1 bg-white border border-slate-200 rounded-xl px-4 py-2.5 text-xs text-slate-900 outline-none focus:border-accent font-mono"
                  />
                  <button
                    onClick={() => handleGenerateIndicator()}
                    disabled={indicatorLoading || !indicatorPrompt.trim()}
                    className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-700 text-white font-bold font-mono text-xs transition disabled:opacity-50 shrink-0"
                  >
                    {indicatorLoading ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                    <span>Generate</span>
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5 font-mono text-xs">
                  {['SMA 20 with green dots when close above it', 'RSI 14 as a separate pane', 'Price range high-low histogram', '21-day rate of change line'].map((chip) => (
                    <button
                      key={chip}
                      onClick={() => {
                        setIndicatorPrompt(chip);
                        handleGenerateIndicator(chip);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-slate-50 hover:bg-violet-50 hover:text-violet-600 text-muted border border-slate-300 text-xs transition text-left"
                    >
                      ⚡ {chip}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-muted">
                  The AI writes a small pure-JS function; it is validated server-side (no imports, no network, no eval)
                  and dry-run against 300 candles before you can add it. It never runs without your explicit click.
                </p>
              </div>

              {indicatorError && (
                <div className="flex items-start gap-2 p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-600">
                  <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div>
                      <strong>Generation failed.</strong> Reason: {indicatorError}
                    </div>
                    {indicator?.code && (
                      <button
                        onClick={handleCopyForAi}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-rose-200 text-rose-600 font-semibold hover:bg-rose-100 transition"
                      >
                        <Copy className="h-3.5 w-3.5" /> Copy for AI (rules + code + error)
                      </button>
                    )}
                  </div>
                </div>
              )}

              {indicator?.ok && indicator.code && (
                <div className="rounded-xl border border-line bg-white space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
                    <span className="flex items-center gap-1.5 text-slate-900 font-bold text-xs font-mono">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" /> {indicator.description}
                    </span>
                    <div className="flex items-center gap-1.5 text-xs font-mono">
                      <span className="px-2 py-0.5 rounded bg-slate-50 border border-slate-200 text-muted">
                        {indicator.pane === 'separate' ? 'separate pane' : 'overlay'}
                      </span>
                      {indicator.dryRun && (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-600">
                          dry-run ok · {indicator.dryRun.points} pts · {indicator.dryRun.ms} ms
                        </span>
                      )}
                    </div>
                  </div>
                  <pre className="mx-4 max-h-56 overflow-auto bg-slate-50 border border-slate-200 rounded-lg p-3 text-[11px] font-mono text-slate-700 leading-relaxed">
                    {indicator.code}
                  </pre>
                  <div className="flex items-center gap-2 px-4 pb-4">
                    <button
                      onClick={handleAddToChart}
                      disabled={addedToChart || !onAddToChart}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-white font-bold font-mono text-xs transition disabled:opacity-50"
                    >
                      <Plus className="h-4 w-4" /> {addedToChart ? 'Added to chart' : 'Add to chart'}
                    </button>
                    <button
                      onClick={handleCopyForAi}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-slate-300 text-muted hover:text-slate-900 font-semibold font-mono text-xs transition"
                    >
                      <Copy className="h-3.5 w-3.5" /> {copiedForAi ? 'Copied!' : 'Copy for AI'}
                    </button>
                    {addedToChart && (
                      <span className="text-xs text-emerald-600">
                        Switch to the Chart tab to see it. It re-attaches on timeframe changes.
                      </span>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
