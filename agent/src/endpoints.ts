/**
 * Custom model endpoints: OpenAI-, Anthropic- and Gemini-compatible servers
 * the user adds by base URL, and base URL overrides (proxies) for built-in
 * providers. Both are written to pi's models.json, which pi re-reads on
 * `modelRuntime.refresh()`. Entries the user or the agent wrote by hand are
 * kept; only providers listed in our state file are managed.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type EndpointApi = "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai" | "mistral-conversations";

export const ENDPOINT_APIS: EndpointApi[] = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai", "mistral-conversations"];

export interface EndpointModel {
	id: string;
	name?: string;
	contextWindow?: number;
	maxTokens?: number;
	reasoning?: boolean;
	vision?: boolean;
}

export interface Endpoint {
	id: string;
	name: string;
	api: EndpointApi;
	baseUrl: string;
	apiKey?: string;
	headers?: Record<string, string>;
	models: EndpointModel[];
}

interface State {
	/** Custom providers we own in models.json. */
	endpoints: Endpoint[];
	/** Built-in provider id -> base URL we set. */
	overrides: Record<string, string>;
}

/** Well-known OpenAI-compatible services pi does not ship. Base URLs only; models come from /models. */
export const ENDPOINT_PRESETS: { id: string; name: string; api: EndpointApi; baseUrl: string; keyUrl?: string }[] = [
	{ id: "custom", name: "OpenAI-compatible", api: "openai-completions", baseUrl: "" },
	{ id: "custom-anthropic", name: "Anthropic-compatible", api: "anthropic-messages", baseUrl: "" },
	{ id: "custom-gemini", name: "Gemini-compatible", api: "google-generative-ai", baseUrl: "" },
	{ id: "deepinfra", name: "DeepInfra", api: "openai-completions", baseUrl: "https://api.deepinfra.com/v1/openai", keyUrl: "https://deepinfra.com/dash/api_keys" },
	{ id: "siliconflow", name: "SiliconFlow", api: "openai-completions", baseUrl: "https://api.siliconflow.com/v1", keyUrl: "https://cloud.siliconflow.com/account/ak" },
	{ id: "chutes", name: "Chutes", api: "openai-completions", baseUrl: "https://llm.chutes.ai/v1", keyUrl: "https://chutes.ai/app/api" },
	{ id: "sambanova", name: "SambaNova", api: "openai-completions", baseUrl: "https://api.sambanova.ai/v1", keyUrl: "https://cloud.sambanova.ai/apis" },
	{ id: "novita", name: "Novita AI", api: "openai-completions", baseUrl: "https://api.novita.ai/openai", keyUrl: "https://novita.ai/settings/key-management" },
	{ id: "dashscope", name: "Alibaba Model Studio", api: "openai-completions", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", keyUrl: "https://modelstudio.console.alibabacloud.com/" },
	{ id: "litellm", name: "LiteLLM proxy", api: "openai-completions", baseUrl: "http://" },
];

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function slug(name: string) {
	return (
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 40) || "custom"
	);
}

/** Trailing slashes break path joins; a pasted ".../chat/completions" is the most common mistake. */
export function normalizeBaseUrl(url: string) {
	let u = url.trim().replace(/\/+$/, "");
	u = u.replace(/\/(chat\/completions|completions|responses|messages)$/i, "");
	if (!/^https?:\/\//i.test(u)) throw new Error("Base URL must start with http:// or https://");
	new URL(u);
	return u;
}

export class Endpoints {
	private state: State;

	constructor(
		private statePath: string,
		private modelsPath: string,
	) {
		this.state = { endpoints: [], overrides: {} };
		try {
			this.state = { ...this.state, ...JSON.parse(readFileSync(statePath, "utf8")) };
		} catch {}
		this.adoptLegacy();
	}

	/**
	 * Builds from before this module wrote `custom-*` providers straight into models.json. Take them over
	 * once, so they show up here and keep working.
	 */
	private adoptLegacy() {
		let doc: any;
		try {
			doc = JSON.parse(readFileSync(this.modelsPath, "utf8"));
		} catch {
			return;
		}
		let adopted = false;
		for (const [id, p] of Object.entries<any>(doc?.providers ?? {})) {
			if (!id.startsWith("custom-") || this.get(id) || !p?.baseUrl || !Array.isArray(p.models)) continue;
			this.state.endpoints.push({
				id,
				name: p.name ?? id,
				api: ENDPOINT_APIS.includes(p.api) ? p.api : "openai-completions",
				baseUrl: p.baseUrl,
				apiKey: p.apiKey && p.apiKey !== "not-needed" ? p.apiKey : undefined,
				headers: p.headers,
				models: p.models.map((m: any) => ({
					id: m.id,
					name: m.name,
					contextWindow: m.contextWindow,
					maxTokens: m.maxTokens,
					reasoning: !!m.reasoning,
					vision: (m.input ?? []).includes("image"),
				})),
			});
			adopted = true;
		}
		if (adopted) this.write();
	}

	/** Without the key: the app never needs it back. */
	summary() {
		return {
			endpoints: this.state.endpoints.map(({ apiKey, ...e }) => ({ ...e, hasKey: !!apiKey })),
			overrides: this.state.overrides,
			presets: ENDPOINT_PRESETS,
		};
	}

	get(id: string) {
		return this.state.endpoints.find((e) => e.id === id);
	}

	isCustom(id: string) {
		return this.state.endpoints.some((e) => e.id === id);
	}

	/**
	 * Adds or updates a custom provider. `builtins` are provider ids pi already has, which a custom one
	 * must not shadow. An empty apiKey on update keeps the stored key.
	 */
	upsert(input: Partial<Endpoint> & { apiKey?: string }, builtins: Set<string>) {
		const name = String(input.name ?? "").trim();
		if (!name) throw new Error("Give the endpoint a name");
		const api = (input.api ?? "openai-completions") as EndpointApi;
		if (!ENDPOINT_APIS.includes(api)) throw new Error(`Unknown API type ${api}`);
		const baseUrl = normalizeBaseUrl(String(input.baseUrl ?? ""));
		const existing = input.id ? this.get(input.id) : undefined;
		let id = existing?.id ?? (input.id && ID_RE.test(input.id) ? input.id : slug(name));
		if (!existing) {
			const base = id;
			for (let n = 2; builtins.has(id) || this.get(id); n++) id = `${base}-${n}`;
		}
		const models = (input.models ?? [])
			.map((m) => ({ ...m, id: String(m.id ?? "").trim() }))
			.filter((m, i, all) => m.id && all.findIndex((x) => x.id === m.id) === i);
		if (!models.length) throw new Error("Add at least one model (or tap Fetch models)");
		const headers = Object.fromEntries(
			Object.entries(input.headers ?? {})
				.map(([k, v]) => [k.trim(), String(v).trim()])
				.filter(([k, v]) => k && v),
		);
		const key = String(input.apiKey ?? "").trim();
		const endpoint: Endpoint = {
			id,
			name,
			api,
			baseUrl,
			apiKey: key || existing?.apiKey,
			headers: Object.keys(headers).length ? headers : undefined,
			models,
		};
		if (existing) Object.assign(existing, endpoint);
		else this.state.endpoints.push(endpoint);
		this.write();
		return id;
	}

	remove(id: string) {
		this.state.endpoints = this.state.endpoints.filter((e) => e.id !== id);
		this.write({ endpoint: id });
	}

	/** Base URL override for a built-in provider; empty clears it. */
	setOverride(providerId: string, baseUrl: string) {
		if (baseUrl.trim()) this.state.overrides[providerId] = normalizeBaseUrl(baseUrl);
		else delete this.state.overrides[providerId];
		this.write(baseUrl.trim() ? undefined : { override: providerId });
	}

	/** Merges our providers into models.json, leaving everything else in it alone. */
	private write(removed?: { endpoint?: string; override?: string }) {
		mkdirSync(dirname(this.statePath), { recursive: true });
		writeFileSync(this.statePath, JSON.stringify(this.state, null, 2));

		let doc: any = {};
		if (existsSync(this.modelsPath)) {
			try {
				doc = JSON.parse(readFileSync(this.modelsPath, "utf8"));
			} catch {
				throw new Error(`${this.modelsPath} is not valid JSON; fix or delete it first`);
			}
		}
		doc.providers ??= {};
		// Custom providers are ours whole; for built-ins we only own baseUrl.
		if (removed?.endpoint) delete doc.providers[removed.endpoint];
		if (removed?.override && doc.providers[removed.override]) {
			delete doc.providers[removed.override].baseUrl;
			if (!Object.keys(doc.providers[removed.override]).length) delete doc.providers[removed.override];
		}
		for (const e of this.state.endpoints) doc.providers[e.id] = toProviderConfig(e);
		for (const [id, baseUrl] of Object.entries(this.state.overrides)) {
			doc.providers[id] = { ...(doc.providers[id] ?? {}), baseUrl };
		}
		doc.$schema ??= "https://pi.dev/schemas/models.schema.json";
		mkdirSync(dirname(this.modelsPath), { recursive: true });
		writeFileSync(this.modelsPath, JSON.stringify(doc, null, 2));
	}
}

function toProviderConfig(e: Endpoint) {
	return {
		name: e.name,
		baseUrl: e.baseUrl,
		api: e.api,
		// pi needs some key to treat the provider as usable; many proxies ignore it.
		apiKey: e.apiKey || "none",
		...(e.headers ? { headers: e.headers } : {}),
		models: e.models.map((m) => ({
			id: m.id,
			...(m.name ? { name: m.name } : {}),
			input: m.vision ? ["text", "image"] : ["text"],
			reasoning: !!m.reasoning,
			...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
			...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
		})),
	};
}

/** Lists what an endpoint serves, using each API family's own model list call. */
export async function fetchModels(
	api: EndpointApi,
	baseUrl: string,
	apiKey: string | undefined,
	headers: Record<string, string> = {},
): Promise<EndpointModel[]> {
	const base = normalizeBaseUrl(baseUrl);
	const h: Record<string, string> = { accept: "application/json", ...headers };
	let url: string;
	if (api === "anthropic-messages") {
		url = /\/v1$/.test(base) ? `${base}/models?limit=1000` : `${base}/v1/models?limit=1000`;
		if (apiKey) h["x-api-key"] = apiKey;
		h["anthropic-version"] = "2023-06-01";
	} else if (api === "google-generative-ai") {
		url = `${base}/models?pageSize=1000`;
		if (apiKey) h["x-goog-api-key"] = apiKey;
	} else if (api === "mistral-conversations") {
		url = `${/\/v1$/.test(base) ? base : `${base}/v1`}/models`;
		if (apiKey) h.authorization = `Bearer ${apiKey}`;
	} else {
		url = `${base}/models`;
		if (apiKey) h.authorization = `Bearer ${apiKey}`;
	}
	const res = await fetch(url, { headers: h, signal: AbortSignal.timeout(20000) });
	const body = await res.text();
	if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${url}: ${body.slice(0, 200)}`);
	let json: any;
	try {
		json = JSON.parse(body);
	} catch {
		throw new Error(`${url} did not return JSON. Check the base URL.`);
	}
	const list: any[] = Array.isArray(json) ? json : (json.data ?? json.models ?? []);
	const out: EndpointModel[] = [];
	for (const m of list) {
		if (api === "google-generative-ai") {
			if (m.supportedGenerationMethods && !m.supportedGenerationMethods.includes("generateContent")) continue;
			const id = String(m.name ?? "").replace(/^models\//, "");
			if (!id) continue;
			out.push({
				id,
				name: m.displayName,
				contextWindow: m.inputTokenLimit,
				maxTokens: m.outputTokenLimit,
				reasoning: !!m.thinking,
				vision: true,
			});
			continue;
		}
		const id = String(m.id ?? m.name ?? "");
		if (!id) continue;
		// Embedding, speech and image models can't chat.
		if (/embed|whisper|tts|dall-e|moderation|rerank|stable-diffusion|flux/i.test(id)) continue;
		const modalities: string[] = m.architecture?.input_modalities ?? m.input_modalities ?? [];
		out.push({
			id,
			name: m.display_name ?? (m.name && m.name !== id ? m.name : undefined),
			contextWindow: num(m.context_length ?? m.context_window ?? m.max_model_len ?? m.max_context_length ?? m.top_provider?.context_length),
			maxTokens: num(m.max_output_tokens ?? m.max_completion_tokens ?? m.top_provider?.max_completion_tokens),
			reasoning: /reason|think|r1\b|o\d|qwq|gpt-5|gpt-6|deepseek-v4|glm-5|kimi-k\d/i.test(id) || (m.supported_parameters ?? []).includes("reasoning"),
			vision: modalities.includes("image") || /vision|-vl\b|vl-|gpt-4o|gpt-5|gpt-6|gemini|claude|pixtral|llava/i.test(id),
		});
	}
	return out.sort((a, b) => a.id.localeCompare(b.id));
}

function num(v: unknown) {
	const n = Number(v);
	return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}
