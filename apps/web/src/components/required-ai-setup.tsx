"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch, getApiUrl } from "@/contexts/workspace-context";
import { useDialog } from "@/lib/use-dialog";

type Mode = "cloud" | "local";
type Provider = {
  id: string;
  label: string;
  mode: Mode;
  url: string;
  capabilities?: string[];
};
type ModelSlot = "main" | "embedding" | "judge" | "hipporag";
type ModelPickerSlot = ModelSlot | "fallback_main" | "background";
type ConfigurationGate = {
  required: boolean;
  valid: boolean;
  reason?: string;
};
type SavedConfiguration = {
  mode?: Mode;
  endpoint_url?: string;
  main?: { provider_id?: string; model_id?: string };
  fallback_main?: { provider_id?: string; model_id?: string } | null;
  embedding?: { provider_id?: string; model_id?: string };
  judge?: { provider_id?: string; model_id?: string };
  hipporag?: { provider_id?: string; model_id?: string };
  background?: BackgroundModel | null;
};
/** An Ollama model for the work that nobody waits for. */
type BackgroundModel = {
  provider_id: "ollama";
  model_id: string;
  endpoint_url: string;
  judge: boolean;
  generation: boolean;
};
const NO_BACKGROUND: BackgroundModel = {
  provider_id: "ollama", model_id: "", endpoint_url: "", judge: true, generation: true,
};

const STEPS = [
  "Mode",
  "Provider",
  "Main model",
  "Embeddings",
  "Judge",
  "HippoRAG",
  "Test",
  "Summary",
];

export function RequiredAiSetup({ demo = false }: { demo?: boolean }) {
  const apiUrl = getApiUrl();
  const dialogRef = useRef<HTMLElement>(null);
  const [gate, setGate] = useState<ConfigurationGate>({
    required: false,
    valid: false,
    reason: "checking_configuration",
  });
  const [forcedOpen, setForcedOpen] = useState(false);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [mode, setMode] = useState<Mode>("local");
  const [providerId, setProviderId] = useState("");
  const [endpointUrl, setEndpointUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiKeys, setApiKeys] = useState<Record<string, string>>({});
  const [models, setModels] = useState<string[]>([]);
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, string[]>>({});
  const [slotProviders, setSlotProviders] = useState<Record<ModelSlot, string>>({
    main: "",
    embedding: "",
    judge: "",
    hipporag: "",
  });
  const [slots, setSlots] = useState<Record<ModelSlot, string>>({
    main: "",
    embedding: "",
    judge: "",
    hipporag: "",
  });
  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [savedMainLoaded, setSavedMainLoaded] = useState(false);
  const [fallbackProviderId, setFallbackProviderId] = useState("");
  const [fallbackModel, setFallbackModel] = useState("");
  const [backgroundEnabled, setBackgroundEnabled] = useState(false);
  const [background, setBackground] = useState<BackgroundModel>(NO_BACKGROUND);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [initializationError, setInitializationError] = useState("");
  const [error, setError] = useState("");
  const [capabilities, setCapabilities] = useState<Record<string, unknown>>({});
  const [testProgress, setTestProgress] = useState(0);
  const [testPhase, setTestPhase] = useState("");
  const [autoResolvedNotice, setAutoResolvedNotice] = useState("");

  const activeProviders = useMemo(
    () => providers.filter((provider) => provider.mode === mode),
    [mode, providers],
  );
  const activeProvider = providers.find((provider) => provider.id === providerId);
  const primaryDegraded = Boolean((capabilities.slots as Record<string, { degraded?: boolean }> | undefined)?.main?.degraded);
  const ollama = providers.find((provider) => provider.mode === "local");
  // In local mode there is one Ollama address, the one of the provider step.
  const backgroundUrl = mode === "local" ? endpointUrl : background.endpoint_url || ollama?.url || "";
  const required = Boolean(gate.required);
  const open = !demo && (required || forcedOpen);

  const refreshGate = useCallback(async () => {
    const response = await apiFetch(`${apiUrl}/api/v1/bootstrap`);
    if (!response.ok) throw new Error("AI configuration status could not be loaded.");
    const payload = await response.json();
    setGate(payload.configurationGate || {
      required: true,
      valid: false,
      reason: "configuration_status_unavailable",
    });
  }, [apiUrl]);

  const loadSetup = useCallback(async (includeProviders = false) => {
    setInitializing(true);
    setInitializationError("");
    try {
      const bootstrapResponse = await apiFetch(`${apiUrl}/api/v1/bootstrap`);
      if (!bootstrapResponse.ok) {
        throw new Error("AI configuration status could not be loaded.");
      }
      const bootstrapPayload = await bootstrapResponse.json();
      const nextGate = bootstrapPayload.configurationGate || {
        required: true,
        valid: false,
        reason: "configuration_status_unavailable",
      };
      setGate(nextGate);
      if (nextGate.valid && !nextGate.required && !includeProviders) return;

      const providerResponse = await apiFetch(`${apiUrl}/api/v1/ai/providers`);
      if (!providerResponse.ok) {
        throw new Error("AI providers could not be loaded.");
      }
      const providerPayload = await providerResponse.json();
      const nextProviders = providerPayload.providers || [];
      if (!nextProviders.length) throw new Error("No AI providers are available.");
      const configurationResponse = await apiFetch(`${apiUrl}/api/v1/ai/configuration`);
      if (!configurationResponse.ok) {
        throw new Error("Saved AI configuration could not be loaded.");
      }
      const configurationPayload = await configurationResponse.json();
      const saved = configurationPayload.configuration as SavedConfiguration | null;
      if (saved && (saved.mode === "cloud" || saved.mode === "local")) {
        const mainProvider = nextProviders.find((item: Provider) => item.id === saved.main?.provider_id && item.mode === saved.mode);
        if (mainProvider) {
          setMode(saved.mode);
          setProviderId(mainProvider.id);
          setEndpointUrl(saved.endpoint_url || mainProvider.url);
          setSlotProviders({
            main: mainProvider.id,
            embedding: saved.embedding?.provider_id || mainProvider.id,
            judge: saved.judge?.provider_id || mainProvider.id,
            hipporag: saved.hipporag?.provider_id || mainProvider.id,
          });
          setSlots({
            main: saved.main?.model_id || "",
            embedding: saved.embedding?.model_id || "",
            judge: saved.judge?.model_id || "",
            hipporag: saved.hipporag?.model_id || "",
          });
          setFallbackEnabled(Boolean(saved.fallback_main));
          setBackgroundEnabled(Boolean(saved.background));
          if (saved.background) setBackground({ ...NO_BACKGROUND, ...saved.background });
          setSavedMainLoaded(true);
          setFallbackProviderId(saved.fallback_main?.provider_id || nextProviders.find((item: Provider) => item.mode === saved.mode && item.id !== mainProvider.id && item.id !== "custom-cloud")?.id || mainProvider.id);
          setFallbackModel(saved.fallback_main?.model_id || "");
        }
      }
      setProviders(nextProviders);
    } catch (caught) {
      setInitializationError(
        caught instanceof Error ? caught.message : "AI setup could not be loaded.",
      );
      setGate((current) => current.valid ? current : {
        required: true,
        valid: false,
        reason: "configuration_status_unavailable",
      });
    } finally {
      setInitializing(false);
    }
  }, [apiUrl]);

  useEffect(() => {
    void loadSetup(false);
    const openSetup = () => {
      setForcedOpen(true);
      void loadSetup(true);
    };
    window.addEventListener("bb:open-ai-setup", openSetup);
    return () => {
      window.removeEventListener("bb:open-ai-setup", openSetup);
    };
  }, [loadSetup]);

  useDialog(open, dialogRef, () => {
    if (!required && !busy) setForcedOpen(false);
  });

  useEffect(() => {
    const options = providers.filter((provider) => provider.mode === mode);
    if (!options.length) return;
    if (!options.some((provider) => provider.id === providerId)) {
      selectProvider(options[0]);
    }
    // Provider list changes only after bootstrap; selection is handled atomically here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, providers]);

  function selectProvider(provider: Provider) {
    setProviderId(provider.id);
    setEndpointUrl(provider.url);
    setApiKey(apiKeys[provider.id] || "");
    setModels([]);
    setModelsByProvider({});
    setSlotProviders({
      main: provider.id,
      embedding: provider.capabilities?.includes("embeddings") === false
        ? providers.find((item) => item.mode === provider.mode && item.capabilities?.includes("embeddings") !== false)?.id || ""
        : provider.id,
      judge: provider.id,
      hipporag: provider.id,
    });
    setSlots({ main: "", embedding: "", judge: "", hipporag: "" });
    setFallbackEnabled(false);
    setSavedMainLoaded(false);
    setFallbackProviderId(
      providers.find((item) => item.mode === provider.mode && item.id !== provider.id && item.id !== "custom-cloud")?.id || provider.id,
    );
    setFallbackModel("");
    setCapabilities({});
    setError("");
  }

  function setSlot(slot: ModelSlot, value: string) {
    setSlots((current) => ({ ...current, [slot]: value }));
    setCapabilities({});
    setError("");
  }

  function setSlotProvider(slot: ModelSlot, nextProviderId: string) {
    setSlotProviders((current) => ({ ...current, [slot]: nextProviderId }));
    setSlot(slot, "");
  }

  function setProviderKey(nextProviderId: string, value: string) {
    setApiKeys((current) => ({ ...current, [nextProviderId]: value }));
    if (nextProviderId === providerId) setApiKey(value);
    const trimmed = value.trim();
    if (mode === "cloud" && trimmed.startsWith("AIza") && providerId !== "gemini" && providerId !== "custom-cloud") {
      const geminiProvider = providers.find((item) => item.id === "gemini");
      if (geminiProvider) {
        setProviderId(geminiProvider.id);
        setEndpointUrl(geminiProvider.url);
        setApiKey(value);
        setApiKeys((current) => ({ ...current, [geminiProvider.id]: value }));
        setSlotProviders({
          main: geminiProvider.id,
          embedding: geminiProvider.id,
          judge: geminiProvider.id,
          hipporag: geminiProvider.id,
        });
      }
    }
  }

  useEffect(() => {
    if (!busy || testProgress <= 0 || testProgress >= 100) return;
    const stages: Array<{ until: number; label: string }> = [
      { until: 30, label: "1/5 Discovering provider model catalog..." },
      { until: 55, label: "2/5 Validating Main chat model..." },
      { until: 75, label: "3/5 Validating Embeddings vector model..." },
      { until: 92, label: "4/5 Validating Judge & HippoRAG compatibility (anti-429)..." },
      { until: 96, label: "5/5 Finalizing 100% compatible configuration..." },
    ];
    const timer = window.setInterval(() => {
      setTestProgress((prev) => {
        if (prev >= 96) return prev;
        const next = Math.min(96, prev + 7);
        const stage = stages.find((item) => next <= item.until) || stages[stages.length - 1];
        setTestPhase(stage.label);
        return next;
      });
    }, 350);
    return () => window.clearInterval(timer);
  }, [busy, testProgress]);

  function applyResolvedConfiguration(resolved: SavedConfiguration | null | undefined) {
    if (!resolved) return;
    if (resolved.mode === "cloud" || resolved.mode === "local") {
      setMode(resolved.mode);
    }
    if (resolved.endpoint_url) {
      setEndpointUrl(resolved.endpoint_url);
    }
    if (resolved.main?.provider_id) {
      setProviderId(resolved.main.provider_id);
    }
    setSlotProviders((current) => ({
      main: resolved.main?.provider_id || current.main,
      embedding: resolved.embedding?.provider_id || current.embedding,
      judge: resolved.judge?.provider_id || current.judge,
      hipporag: resolved.hipporag?.provider_id || current.hipporag,
    }));
    setSlots((current) => ({
      main: resolved.main?.model_id || current.main,
      embedding: resolved.embedding?.model_id || current.embedding,
      judge: resolved.judge?.model_id || current.judge,
      hipporag: resolved.hipporag?.model_id || current.hipporag,
    }));
    if (resolved.background) setBackground({ ...NO_BACKGROUND, ...resolved.background });
  }

  async function autoConfigure(saveImmediately = false) {
    setBusy(true);
    setError("");
    setAutoResolvedNotice("");
    setTestProgress(15);
    setTestPhase("1/5 Auto-detecting provider & best predefined models...");
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/ai/configuration/auto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: apiKey.trim() || String(apiKeys[providerId] || "").trim(),
          provider_id: providerId,
          endpoint_url: endpointUrl.trim(),
          mode,
          save: saveImmediately,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(readError(payload));
      applyResolvedConfiguration(payload.configuration as SavedConfiguration);
      if (Array.isArray(payload.catalogModels) && payload.catalogModels.length) {
        setModels(payload.catalogModels.map((item: unknown) => String(item)));
      }
      setCapabilities(payload.capabilitySnapshot || { validated: true });
      setTestProgress(100);
      setTestPhase("100% — Auto configuration & compatibility test passed!");
      setAutoResolvedNotice(
        "Auto Config selected and verified the best predefined models for Main, Embeddings, Judge, and HippoRAG (100% compatible).",
      );
      if (saveImmediately && payload.saved) {
        setGate(payload.configurationGate || { required: false, valid: true });
        setForcedOpen(false);
        setApiKey("");
        setApiKeys({});
        await refreshGate();
        window.dispatchEvent(new Event("bb:ai-configuration-changed"));
      } else {
        setStep(7);
      }
    } catch (caught) {
      setTestProgress(0);
      setTestPhase("");
      setError(caught instanceof Error ? caught.message : "Auto configuration failed.");
    } finally {
      setBusy(false);
    }
  }

  async function loadModels(targetProviderId = providerId, slot?: ModelPickerSlot, endpoint = "") {
    const targetProvider = providers.find((provider) => provider.id === targetProviderId);
    const targetEndpoint = endpoint.trim() || (targetProviderId === providerId
      ? endpointUrl.trim()
      : String(targetProvider?.url || "").trim());
    if (!targetProviderId || !targetEndpoint) return;
    const cacheKey = slot ? `${targetProviderId}:${slot}` : targetProviderId;
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch(
        `${apiUrl}/api/v1/ai/providers/${encodeURIComponent(targetProviderId)}/models`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpoint_url: targetEndpoint,
            api_key: String(apiKeys[targetProviderId] || (targetProviderId === providerId ? apiKey : "")).trim(),
            capability: slot === "embedding" ? "embeddings" : undefined,
          }),
        },
      );
      const payload = await response.json();
      if (!response.ok) throw new Error(readError(payload));
      const ids = Array.from(
        new Set<string>(
          (payload.models || [])
            .map((model: { id?: unknown }) => String(model.id || "").trim())
            .filter(Boolean),
        ),
      );
      setModelsByProvider((current) => ({ ...current, [cacheKey]: ids }));
      if (!slot && targetProviderId === providerId) setModels(ids);
      if (!ids.length) {
        throw new Error(
          slot === "embedding"
            ? "The provider returned no models that passed the embeddings API probe."
            : "The provider returned no models.",
        );
      }
    } catch (caught) {
      setModelsByProvider((current) => ({ ...current, [cacheKey]: [] }));
      if (!slot && targetProviderId === providerId) setModels([]);
      setError(caught instanceof Error ? caught.message : "Models could not be loaded.");
    } finally {
      setBusy(false);
    }
  }

  function configuration() {
    return {
      schema_version: 2,
      mode,
      endpoint_url: endpointUrl.trim(),
      main: { provider_id: slotProviders.main, model_id: slots.main.trim() },
      fallback_main: fallbackEnabled
        ? { provider_id: fallbackProviderId, model_id: fallbackModel.trim() }
        : null,
      embedding: { provider_id: slotProviders.embedding, model_id: slots.embedding.trim() },
      judge: {
        enabled: true,
        mode: "single_model",
        provider_id: slotProviders.judge,
        model_id: slots.judge.trim(),
      },
      hipporag: {
        enabled: true,
        provider_id: slotProviders.hipporag,
        model_id: slots.hipporag.trim(),
      },
      background: backgroundEnabled
        ? { ...background, model_id: background.model_id.trim(), endpoint_url: mode === "local" ? "" : backgroundUrl.trim() }
        : null,
      capability_snapshot: capabilities,
    };
  }

  async function validateConfiguration() {
    setBusy(true);
    setError("");
    setAutoResolvedNotice("");
    setTestProgress(15);
    setTestPhase("1/5 Connecting to provider & checking model catalog...");
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/ai/configuration/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          configuration: configuration(),
          api_key: apiKey.trim(),
          api_keys: apiKeys,
          auto_resolve: true,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(readError(payload));
      applyResolvedConfiguration(payload.configuration as SavedConfiguration);
      const resolvedMap = (payload.autoResolvedSlots || {}) as Record<string, string>;
      const resolvedEntries = Object.entries(resolvedMap);
      if (resolvedEntries.length > 0) {
        setAutoResolvedNotice(
          `Auto-adjusted rate-limited or unavailable slots to verified models: ${resolvedEntries
            .map(([slotName, modelName]) => `${slotName} → ${modelName}`)
            .join(", ")}.`,
        );
      }
      setCapabilities(payload.capabilitySnapshot || {});
      setTestProgress(100);
      setTestPhase("100% — Compatibility test passed!");
      setStep(7);
    } catch (caught) {
      setTestProgress(0);
      setTestPhase("");
      setError(caught instanceof Error ? caught.message : "Compatibility test failed.");
    } finally {
      setBusy(false);
    }
  }

  async function commitConfiguration() {
    setBusy(true);
    setError("");
    try {
      const response = await apiFetch(`${apiUrl}/api/v1/ai/configuration`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          configuration: {
            ...configuration(),
            capability_snapshot: capabilities,
          },
          api_key: apiKey.trim(),
          api_keys: apiKeys,
          auto_resolve: true,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(readError(payload));
      setGate(payload.configurationGate || { required: false, valid: true });
      setForcedOpen(false);
      setApiKey("");
      setApiKeys({});
      await refreshGate();
      window.dispatchEvent(new Event("bb:ai-configuration-changed"));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Configuration could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  function canContinue() {
    if (step === 0) return activeProviders.length > 0 && !initializationError;
    if (step === 1) {
      return Boolean(
        providerId &&
          endpointUrl.trim() &&
          (models.length || savedMainLoaded),
      );
    }
    if (step === 2) return Boolean(slots.main.trim()) && (!fallbackEnabled || Boolean(
      fallbackProviderId && fallbackModel.trim()
      && (fallbackProviderId !== slotProviders.main || fallbackModel.trim() !== slots.main.trim()),
    )) && (!backgroundEnabled || Boolean(
      background.model_id.trim() && (background.judge || background.generation),
    ));
    if (step === 3) return Boolean(slots.embedding.trim());
    if (step === 4) return Boolean(slots.judge.trim());
    if (step === 5) return Boolean(slots.hipporag.trim());
    return true;
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-3 backdrop-blur-sm"
      role="presentation"
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-md border border-border bg-panel shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-setup-title"
        aria-busy={initializing || busy}
      >
        <header className="border-b border-border px-5 py-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase text-accent">AI setup</p>
              <h2 id="ai-setup-title" className="mt-1 text-xl font-semibold">
                {STEPS[step]}
              </h2>
            </div>
            {!required && (
              <button
                type="button"
                className="rounded-md border border-border px-3 py-1.5 text-sm text-muted hover:bg-surface"
                onClick={() => setForcedOpen(false)}
              >
                Close
              </button>
            )}
          </div>
          <ol className="mt-4 grid grid-cols-4 gap-1 sm:grid-cols-8" aria-label="Setup progress">
            {STEPS.map((label, index) => (
              <li key={label}>
                <button
                  type="button"
                  disabled={index > step || busy}
                  onClick={() => setStep(index)}
                  className={`h-1.5 w-full rounded-sm ${
                    index <= step ? "bg-accent" : "bg-surface"
                  }`}
                  aria-label={label}
                  title={label}
                />
              </li>
            ))}
          </ol>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {initializationError && (
            <div className="mb-5 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger" role="alert">
              <p>{initializationError}</p>
              <button type="button" className="bb-action mt-3 px-3 py-1.5 text-xs" onClick={() => void loadSetup(true)} disabled={initializing}>
                {initializing ? "Checking..." : "Retry setup check"}
              </button>
            </div>
          )}
          {initializing && providers.length === 0 && !initializationError && (
            <div className="flex items-center gap-3 py-8 text-sm text-muted" role="status">
              <span className="size-5 animate-spin rounded-full border-2 border-border border-t-accent" />
              Loading AI providers and configuration status...
            </div>
          )}
          {step === 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {(["local", "cloud"] as Mode[]).map((item) => (
                <button
                  type="button"
                  key={item}
                  onClick={() => setMode(item)}
                  className={`rounded-md border p-4 text-left ${
                    mode === item
                      ? "border-accent bg-accent-soft"
                      : "border-border bg-background hover:bg-surface"
                  }`}
                >
                  <span className="block text-base font-semibold">
                    {item === "local" ? "Local / Ollama" : "Cloud"}
                  </span>
                  <span className="mt-1 block text-sm text-muted">
                    {item === "local"
                      ? "Models run on this network."
                      : "Each AI role can use its own cloud provider."}
                  </span>
                </button>
              ))}
            </div>
          )}

          {step === 1 && (
            <div className="space-y-4">
              <Field label="Provider">
                <select
                  value={providerId}
                  onChange={(event) => {
                    const provider = providers.find(
                      (item) => item.id === event.target.value,
                    );
                    if (provider) selectProvider(provider);
                  }}
                  className="w-full rounded-md border border-border bg-background px-3 py-2"
                >
                  {activeProviders.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {provider.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Provider URL">
                <input
                  value={endpointUrl}
                  onChange={(event) => setEndpointUrl(event.target.value)}
                  readOnly={activeProvider?.id !== "custom-cloud" && activeProvider?.mode !== "local"}
                  className="w-full rounded-md border border-border bg-background px-3 py-2 read-only:text-muted"
                />
                {mode === "local" && <span className="mt-1 block text-xs leading-5 text-muted">
                  Ollama can run on another computer of your network, for example http://192.168.0.20:11434. A small server such as a Raspberry Pi is too slow for most models.
                </span>}
              </Field>
              {mode === "cloud" && (
                <Field label="API key">
                  <input
                    type="password"
                    value={apiKey}
                    autoComplete="off"
                    onChange={(event) => setProviderKey(providerId, event.target.value)}
                    className="w-full rounded-md border border-border bg-background px-3 py-2"
                  />
                  <span className="mt-1 block text-xs text-muted">
                    Leave blank to reuse a saved key for this provider.
                  </span>
                </Field>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadModels()}
                  disabled={busy || !endpointUrl.trim()}
                  className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {busy && testProgress === 0 ? "Testing..." : "Load models"}
                </button>
                <button
                  type="button"
                  onClick={() => void autoConfigure(false)}
                  disabled={busy || !endpointUrl.trim()}
                  className="rounded-md border border-accent bg-accent-soft px-4 py-2 text-sm font-semibold text-accent hover:bg-accent hover:text-white disabled:opacity-50"
                >
                  {busy && testProgress > 0 ? "Auto configuring..." : "Auto Config (Best Predefined Models)"}
                </button>
              </div>
              {testProgress > 0 && busy && (
                <div className="space-y-1.5 rounded-md border border-border bg-background p-3">
                  <div className="flex items-center justify-between text-xs font-medium text-foreground">
                    <span>{testPhase || "Testing configuration..."}</span>
                    <span>{testProgress}%</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Configuration compatibility progress"
                    aria-valuenow={testProgress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-2 w-full overflow-hidden rounded-full bg-surface"
                  >
                    <div
                      className="h-full bg-accent transition-all duration-300"
                      style={{ width: `${testProgress}%` }}
                    />
                  </div>
                </div>
              )}
              {models.length > 0 && (
                <p className="text-sm text-success">{models.length} models available.</p>
              )}
              {savedMainLoaded && models.length === 0 && (
                <p className="text-xs text-muted">Saved main model retained. Final validation will verify all available roles and the alternate model.</p>
              )}
            </div>
          )}

          {step >= 2 && step <= 5 && (() => {
            const slot = (["main", "embedding", "judge", "hipporag"] as ModelSlot[])[step - 2];
            const selectedProvider = slotProviders[slot] || providerId;
            return (
              <div className="space-y-5">
              <SlotModelPicker
                label={slot === "main" ? "Main" : STEPS[step]}
                slot={slot}
                mode={mode}
                providerId={selectedProvider}
                providers={slot === "embedding" ? activeProviders.filter((provider) => provider.capabilities?.includes("embeddings") !== false) : activeProviders}
                apiKey={apiKeys[selectedProvider] || ""}
                value={slots[slot]}
                models={modelsByProvider[`${selectedProvider}:${slot}`] || (slot === "embedding" ? [] : selectedProvider === providerId ? models : [])}
                busy={busy}
                lockProvider={slot === "main"}
                onProviderChange={(value) => setSlotProvider(slot, value)}
                onApiKeyChange={(value) => setProviderKey(selectedProvider, value)}
                onLoadModels={() => void loadModels(selectedProvider, slot)}
                onChange={(value) => setSlot(slot, value)}
              />
              {step === 2 && <div className="space-y-4 border-t border-border pt-4">
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={fallbackEnabled} onChange={(event) => setFallbackEnabled(event.target.checked)} />
                  <span>Use a verified alternate chat model if the main provider is temporarily unavailable.</span>
                </label>
                {fallbackEnabled && <SlotModelPicker
                  label="Fallback"
                  slot="fallback_main"
                  mode={mode}
                  providerId={fallbackProviderId}
                  providers={activeProviders.filter((provider) => provider.id !== "custom-cloud")}
                  apiKey={apiKeys[fallbackProviderId] || ""}
                  value={fallbackModel}
                  models={modelsByProvider[`${fallbackProviderId}:fallback_main`] || []}
                  busy={busy}
                  lockProvider={false}
                  onProviderChange={(value) => { setFallbackProviderId(value); setFallbackModel(""); }}
                  onApiKeyChange={(value) => setProviderKey(fallbackProviderId, value)}
                  onLoadModels={() => void loadModels(fallbackProviderId, "fallback_main")}
                  onChange={setFallbackModel}
                />}
                <p className="text-xs text-muted">Fallback stays within the selected local/cloud mode. Cloud content is sent only to the alternate provider you configure and test here; authentication and policy refusals do not trigger a retry.</p>
                <div className="space-y-4 border-t border-border pt-4">
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" className="mt-1" checked={backgroundEnabled} onChange={(event) => { setBackgroundEnabled(event.target.checked); setCapabilities({}); }} />
                    <span>
                      {mode === "cloud" ? "Use a local Ollama model for background work." : "Use another local model for background work."}
                      <span className="mt-1 block text-xs leading-5 text-muted">
                        {mode === "cloud"
                          ? "The main model still answers Ask. Background work has no cost per call, and it waits in the queue while the computer with Ollama is off."
                          : "A smaller model can process notes while the main model answers Ask."}
                      </span>
                    </span>
                  </label>
                  {backgroundEnabled && <>
                    {mode === "cloud" && <Field label="Ollama address">
                      <input
                        value={backgroundUrl}
                        onChange={(event) => { setBackground((current) => ({ ...current, endpoint_url: event.target.value })); setCapabilities({}); }}
                        className="w-full rounded-md border border-border bg-background px-3 py-2"
                      />
                    </Field>}
                    <button type="button" className="bb-action px-3 py-2 text-sm disabled:opacity-50" disabled={busy || !ollama || !backgroundUrl.trim()}
                      onClick={() => void loadModels(ollama?.id, "background", backgroundUrl)}>
                      {busy ? "Loading models..." : "Load background models"}
                    </button>
                    <Field label="Background model">
                      <input
                        list="models-background"
                        value={background.model_id}
                        placeholder="Select an Ollama chat model"
                        onChange={(event) => { setBackground((current) => ({ ...current, model_id: event.target.value })); setCapabilities({}); }}
                        className="w-full rounded-md border border-border bg-background px-3 py-2"
                      />
                      <datalist id="models-background">
                        {(modelsByProvider[`${ollama?.id}:background`] || []).map((model) => <option key={model} value={model} />)}
                      </datalist>
                    </Field>
                    <fieldset className="space-y-2 text-sm">
                      <legend className="mb-1.5 font-medium">Work for this model</legend>
                      {([
                        ["generation", "Concepts, connections and insights"],
                        ["judge", "Judge (checks the evidence of each result)"],
                      ] as const).map(([task, label]) => (
                        <label key={task} className="flex items-start gap-2">
                          <input type="checkbox" className="mt-1" checked={background[task]} onChange={(event) => { setBackground((current) => ({ ...current, [task]: event.target.checked })); setCapabilities({}); }} />
                          <span>{label}</span>
                        </label>
                      ))}
                    </fieldset>
                  </>}
                </div>
              </div>}
              </div>
            );
          })()}

          {step === 6 && (
            <div className="space-y-4">
              <Summary mode={mode} providers={slotProviders} slots={slots} />
              {fallbackEnabled && <p className="text-sm text-muted">Alternate chat route: {fallbackProviderId} · {fallbackModel}. It will be used only for eligible primary failures.</p>}
              {backgroundEnabled && <BackgroundSummary background={background} url={backgroundUrl} />}
              {testProgress > 0 && (
                <div className="space-y-1.5 rounded-md border border-border bg-background p-3">
                  <div className="flex items-center justify-between text-xs font-medium text-foreground">
                    <span>{testPhase || "Testing configuration..."}</span>
                    <span>{testProgress}%</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Configuration compatibility progress"
                    aria-valuenow={testProgress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-2 w-full overflow-hidden rounded-full bg-surface"
                  >
                    <div
                      className="h-full bg-accent transition-all duration-300"
                      style={{ width: `${testProgress}%` }}
                    />
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={validateConfiguration}
                  disabled={busy}
                  className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {busy ? "Testing configuration..." : "Run compatibility tests"}
                </button>
                <button
                  type="button"
                  onClick={() => void autoConfigure(false)}
                  disabled={busy}
                  className="rounded-md border border-accent bg-accent-soft px-4 py-2 text-sm font-semibold text-accent hover:bg-accent hover:text-white disabled:opacity-50"
                >
                  {busy ? "Auto configuring..." : "Auto Config & Test"}
                </button>
              </div>
            </div>
          )}

          {step === 7 && (
            <div className="space-y-4">
              <Summary mode={mode} providers={slotProviders} slots={slots} />
              {fallbackEnabled && <p className="text-sm text-muted">Alternate chat route: {fallbackProviderId} · {fallbackModel}.</p>}
              {backgroundEnabled && <BackgroundSummary background={background} url={backgroundUrl} />}
              {testProgress > 0 && (
                <div className="space-y-1.5 rounded-md border border-success/40 bg-success/10 p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-success">
                    <span>{testPhase || "100% — Compatibility test passed!"}</span>
                    <span>100%</span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Configuration compatibility progress"
                    aria-valuenow={100}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-2 w-full overflow-hidden rounded-full bg-background/60"
                  >
                    <div className="h-full w-full bg-success transition-all duration-300" />
                  </div>
                </div>
              )}
              {autoResolvedNotice && (
                <p className="rounded-md border border-accent/40 bg-accent-soft px-3 py-2 text-xs text-foreground">
                  {autoResolvedNotice}
                </p>
              )}
              <p className="rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm text-success">
                {primaryDegraded ? "Alternate model verified. The saved primary is currently unavailable; BerryBrain will use the alternate for eligible failures." : "Provider and model compatibility verified."}
              </p>
            </div>
          )}

          {error && (
            <p className="mt-4 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-foreground" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="flex items-center justify-between border-t border-border px-5 py-4">
          <button
            type="button"
            onClick={() => setStep((current) => Math.max(0, current - 1))}
            disabled={step === 0 || busy || initializing}
            className="rounded-md border border-border px-4 py-2 text-sm disabled:opacity-40"
          >
            Back
          </button>
          {step < 6 && (
            <button
              type="button"
              onClick={() => setStep((current) => Math.min(7, current + 1))}
              disabled={!canContinue() || busy || initializing}
              className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
            >
              Continue
            </button>
          )}
          {step === 7 && (
            <button
              type="button"
              onClick={commitConfiguration}
              disabled={busy || !Object.keys(capabilities).length}
              className="rounded-md bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
            >
              {busy ? "Saving..." : "Finish setup"}
            </button>
          )}
        </footer>
      </section>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}

function SlotModelPicker({
  label,
  slot,
  mode,
  providerId,
  providers,
  apiKey,
  value,
  models,
  busy,
  lockProvider,
  onProviderChange,
  onApiKeyChange,
  onLoadModels,
  onChange,
}: {
  label: string;
  slot: ModelPickerSlot;
  mode: Mode;
  providerId: string;
  providers: Provider[];
  apiKey: string;
  value: string;
  models: string[];
  busy: boolean;
  lockProvider: boolean;
  onProviderChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onLoadModels: () => void;
  onChange: (value: string) => void;
}) {
  const listId = `models-${label.toLowerCase().replace(/\s+/g, "-")}`;
  return (
    <div className="space-y-4">
      <Field label={`${label} provider`}>
        <select
          value={providerId}
          disabled={lockProvider}
          onChange={(event) => onProviderChange(event.target.value)}
          className="w-full rounded-md border border-border bg-background px-3 py-2 disabled:text-muted"
        >
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>{provider.label}</option>
          ))}
        </select>
      </Field>
      {providerId === "opencode-zen" && (
        <p className="text-xs leading-5 text-muted">
          OpenCode Zen: only Chat Completions-compatible models are supported here.
          For embeddings, select another cloud provider and its API key in the embeddings step.
        </p>
      )}
      {mode === "cloud" && (
        <Field label={`${label} provider API key`}>
          <input
            type="password"
            value={apiKey}
            autoComplete="off"
            onChange={(event) => onApiKeyChange(event.target.value)}
            placeholder="Leave blank to reuse a saved key"
            className="w-full rounded-md border border-border bg-background px-3 py-2"
          />
        </Field>
      )}
      <button
        type="button"
        onClick={onLoadModels}
        disabled={busy || !providerId}
        className="bb-action px-3 py-2 text-sm disabled:opacity-50"
      >
        {busy ? "Loading models..." : `Load ${label.toLowerCase()} models`}
      </button>
      <Field label={`${label} model`}>
        <input
          list={listId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={slot === "embedding" ? "Select an embeddings-capable model" : "Select a chat model"}
          className="w-full rounded-md border border-border bg-background px-3 py-2"
        />
        <datalist id={listId}>
          {models.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
      </Field>
      {slot === "embedding" && (
        <p className="text-xs leading-5 text-muted">
          Changing this model requires a full vector reindex. Indexing and queries must use the same embeddings model.
        </p>
      )}
    </div>
  );
}

function Summary({
  mode,
  providers,
  slots,
}: {
  mode: Mode;
  providers: Record<ModelSlot, string>;
  slots: Record<ModelSlot, string>;
}) {
  return (
    <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2 rounded-md border border-border bg-background p-4 text-sm">
      <dt className="text-muted">Mode</dt><dd>{mode}</dd>
      <dt className="text-muted">Main</dt><dd className="break-all">{providers.main} / {slots.main}</dd>
      <dt className="text-muted">Embeddings</dt><dd className="break-all">{providers.embedding} / {slots.embedding}</dd>
      <dt className="text-muted">Judge</dt><dd className="break-all">{providers.judge} / {slots.judge}</dd>
      <dt className="text-muted">HippoRAG</dt><dd className="break-all">{providers.hipporag} / {slots.hipporag}</dd>
    </dl>
  );
}

function BackgroundSummary({ background, url }: { background: BackgroundModel; url: string }) {
  const work = [background.generation && "concepts, connections and insights", background.judge && "Judge"].filter(Boolean).join("; ");
  return <p className="break-words text-sm text-muted">Background work: {background.model_id} on {url} ({work}).</p>;
}

function readError(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "Request failed.";
  const value = payload as { detail?: unknown; error?: unknown };
  if (typeof value.error === "string") return value.error;
  if (typeof value.detail === "string") return value.detail;
  if (value.detail && typeof value.detail === "object") {
    const detail = value.detail as { code?: unknown; models?: unknown; failures?: unknown; provider?: unknown };
    if (detail.code === "models_unavailable" && Array.isArray(detail.models)) {
      const models = detail.models.map((item) => {
        if (!item || typeof item !== "object") return String(item);
        const missing = item as Record<string, unknown>;
        return `${String(missing.slot || "slot")}: ${String(missing.provider || "provider")} / ${String(missing.model || "model")}`;
      });
      return `Models unavailable: ${models.join(", ")}`;
    }
    if (detail.code === "provider_key_required") {
      return `An API key is required for ${String(detail.provider || "the selected provider")}.`;
    }
    if (detail.code === "provider_compatibility_failed") {
      return `${String(detail.provider || "Provider")} compatibility test failed.`;
    }
    if (detail.code === "model_capability_mismatch" && Array.isArray(detail.failures)) {
      const failures = detail.failures
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => {
          const slot = String(item.slot || "model");
          const model = String(item.model || "unknown");
          const capability = String(item.capability || "requested capability");
          const status = item.status ? `, HTTP ${String(item.status)}` : "";
          const reason = typeof item.reason === "string" ? item.reason : "Check the provider configuration and retry.";
          return `${slot}: ${model} — ${capability} validation failed${status}. ${reason}`;
        });
      if (failures.length) return failures.join("; ");
    }
  }
  return "Request failed.";
}
