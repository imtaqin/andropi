/**
 * Model routers: virtual models (pi's registerVirtualModel) the user builds
 * in the app. A router picks a physical model for every request:
 *
 * - a short, simple message goes to the fast model, real work to the main one;
 * - a message with images goes to a model that can see them;
 * - tool follow-ups stay on the model that handled the turn (keeps the cache);
 * - a failed request is retried on the next model of the failover list, or
 *   on a model with a bigger context window when the context overflowed.
 */

import { readFileSync, writeFileSync } from "node:fs";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

export const ROUTER_PROVIDER = "andropi";

export interface ModelRef {
	provider: string;
	model: string;
}

export interface RouterConfig {
	id: string;
	name: string;
	/** Handles real work and anything the rules don't send elsewhere. */
	primary: ModelRef;
	/** Quick questions and summaries. Optional. */
	fast?: ModelRef | null;
	/** Messages with images when the primary can't see. Optional. */
	vision?: ModelRef | null;
	/** Tried in order when a request fails. */
	failover?: ModelRef[];
	/** Send simple messages to the fast model. Off means "failover only". */
	smart?: boolean;
}

const WORK =
	/\b(implement|build|create|write|refactor|debug|fix|error|bug|deploy|migrate|optimi[sz]e|design|architect|test|install|setup|set up|add|convert|port|rewrite|review|analy[sz]e|bikin|buat|benerin|perbaiki|tambah|ubah|ganti|pasang|jalankan|deploy|hapus)\b/i;

/** True for messages a small model handles as well as a big one. */
export function looksSimple(text: string) {
	const t = text.trim();
	if (!t) return true;
	if (t.length > 220 || t.includes("```") || t.split("\n").length > 4) return false;
	if (WORK.test(t)) return false;
	// Paths and file names usually mean work on the project.
	if (/[\w-]+\.(ts|js|py|dart|kt|java|go|rs|html|css|json|md|yml|yaml|sh)\b|\/\w+\//.test(t)) return false;
	return true;
}

function lastUser(messages: readonly any[]) {
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "user") return messages[i];
	return undefined;
}

function textOf(message: any): string {
	if (!message) return "";
	if (typeof message.content === "string") return message.content;
	return (message.content ?? [])
		.filter((c: any) => c.type === "text")
		.map((c: any) => c.text)
		.join("\n");
}

function hasImages(message: any) {
	return Array.isArray(message?.content) && message.content.some((c: any) => c.type === "image");
}

const OVERFLOW = /context|too long|too many tokens|maximum.*tokens|token limit|prompt is too long|reduce the length/i;

export class Routers {
	list: RouterConfig[] = [];

	constructor(
		private path: string,
		private runtime: () => ModelRuntime,
	) {
		try {
			this.list = JSON.parse(readFileSync(path, "utf8"));
		} catch {}
	}

	summary() {
		return this.list;
	}

	save(input: Partial<RouterConfig>) {
		const name = String(input.name ?? "").trim() || "Auto";
		if (!input.primary?.provider || !input.primary?.model) throw new Error("Pick a main model");
		let id = input.id && this.list.some((r) => r.id === input.id) ? input.id : undefined;
		if (!id) {
			const base =
				name
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, "-")
					.replace(/^-+|-+$/g, "") || "auto";
			id = base;
			for (let n = 2; this.list.some((r) => r.id === id); n++) id = `${base}-${n}`;
		}
		const config: RouterConfig = {
			id,
			name,
			primary: input.primary,
			fast: input.fast?.model ? input.fast : null,
			vision: input.vision?.model ? input.vision : null,
			failover: (input.failover ?? []).filter((f) => f?.provider && f?.model),
			smart: input.smart !== false,
		};
		const at = this.list.findIndex((r) => r.id === id);
		if (at >= 0) this.list[at] = config;
		else this.list.push(config);
		this.persist();
		this.register(config);
		return config;
	}

	remove(id: string) {
		this.list = this.list.filter((r) => r.id !== id);
		this.persist();
		try {
			this.runtime().unregisterVirtualModel(ROUTER_PROVIDER, id);
		} catch {}
	}

	registerAll() {
		for (const r of this.list) {
			try {
				this.register(r);
			} catch (e) {
				process.stderr.write(`router ${r.id}: ${(e as Error).message}\n`);
			}
		}
	}

	private persist() {
		writeFileSync(this.path, JSON.stringify(this.list, null, 2));
	}

	/** A model that is in the catalog and has credentials, or undefined. */
	private usable(ref: ModelRef | null | undefined) {
		if (!ref) return undefined;
		const rt = this.runtime();
		const model = rt.getPhysicalModel(ref.provider, ref.model);
		return model && rt.hasConfiguredAuth(ref.provider) ? model : undefined;
	}

	/** The chain a failed request walks: main model, then the failover list. */
	private chain(r: RouterConfig) {
		return [r.primary, ...(r.failover ?? []), r.fast].filter(Boolean) as ModelRef[];
	}

	private register(r: RouterConfig) {
		const primary = this.runtime().getPhysicalModel(r.primary.provider, r.primary.model);
		this.runtime().registerVirtualModel({
			provider: ROUTER_PROVIDER,
			id: r.id,
			name: r.name,
			thinkingLevels: ["off", "minimal", "low", "medium", "high"],
			contextWindow: primary?.contextWindow,
			maxTokens: primary?.maxTokens,
			input: ["text", "image"],
			route: (request) => {
				const level = request.thinkingLevel;
				const pick = (ref: ModelRef | null | undefined) => {
					const model = this.usable(ref);
					return model ? { model, thinkingLevel: level } : undefined;
				};
				const any = () => {
					for (const ref of this.chain(r)) {
						const hit = pick(ref);
						if (hit) return hit;
					}
					throw new Error(`Router "${r.name}": none of its models has a key. Connect a provider or edit the router.`);
				};

				if (request.reason === "retry" && request.failed) {
					const failed = request.failed;
					const error = String(failed.message?.errorMessage ?? "");
					const chain = this.chain(r);
					if (OVERFLOW.test(error)) {
						// A bigger window beats the next in line.
						const bigger = chain
							.map((ref) => this.usable(ref))
							.filter((m) => m && (m.contextWindow ?? 0) > (failed.model.contextWindow ?? 0))
							.sort((a, b) => (b!.contextWindow ?? 0) - (a!.contextWindow ?? 0))[0];
						if (bigger) return { model: bigger, thinkingLevel: level };
					}
					const at = chain.findIndex((ref) => ref.provider === failed.model.provider && ref.model === failed.model.id);
					for (const ref of [...chain.slice(at + 1), ...chain.slice(0, Math.max(at, 0))]) {
						const hit = pick(ref);
						if (hit && !(ref.provider === failed.model.provider && ref.model === failed.model.id)) return hit;
					}
					return { model: failed.model, thinkingLevel: failed.thinkingLevel ?? level };
				}

				// Tool results and other follow-ups stay put, so the prompt cache holds.
				if (request.reason === "continuation" && request.previous && this.usable({ provider: request.previous.model.provider, model: request.previous.model.id })) {
					return { model: request.previous.model, thinkingLevel: level };
				}

				// Compaction summaries and other side requests: cheap is fine.
				if (request.reason === "direct") return pick(r.fast) ?? any();

				const user = lastUser(request.messages);
				if (hasImages(user)) {
					const main = this.usable(r.primary);
					if (main?.input?.includes("image")) return { model: main, thinkingLevel: level };
					const seeing = pick(r.vision) ?? this.chain(r).map(pick).find((h) => h?.model.input?.includes("image"));
					if (seeing) return seeing;
				}
				if (r.smart !== false && r.fast && looksSimple(textOf(user))) {
					const fast = pick(r.fast);
					if (fast) return fast;
				}
				return any();
			},
		});
	}
}
