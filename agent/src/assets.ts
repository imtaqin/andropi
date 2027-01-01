/**
 * Design assets for the pages and apps the agent builds, as built-in tools (no Python, no API keys):
 *
 * - illustrations: Storyset (storyset.com), read from its public HTML; free with credit
 * - icons: Iconify (api.iconify.design), 200k+ icons from Lucide, Tabler, Material, Phosphor and more
 * - logos: svgl (svgl.app) for full-color brand logos, Simple Icons for one-color ones
 * - photos: Openverse (openverse.org), openly licensed images with attribution
 * - fonts: Fontsource's catalogue, answered with the CSS to load a family
 *
 * The Storyset part follows the ideas of ReverserID/MCP-STORYSET, rewritten in TypeScript.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { Type } from "typebox";

const UA = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36";
export const KINDS = ["illustration", "icon", "logo", "photo", "font"] as const;
export type Kind = (typeof KINDS)[number];
export const ILLUSTRATION_STYLES = ["amico", "bro", "cuate", "pana", "rafiki"] as const;
const DEFAULT_DIR = "assets";
const SUBDIR: Record<Kind, string> = { illustration: "illustrations", icon: "icons", logo: "logos", photo: "photos", font: "fonts" };

export interface Found {
	/** Pass back to asset_download. */
	id: string;
	title: string;
	detail?: string;
	url?: string;
}

// ---------------------------------------------------------------------------
// HTTP

async function get(url: string, signal?: AbortSignal, accept404 = false): Promise<Response> {
	const res = await fetch(url, {
		headers: { "user-agent": UA, "accept-language": "en-US,en;q=0.9" },
		redirect: "follow",
		signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
	});
	if (!res.ok && !(accept404 && res.status === 404)) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
	return res;
}

async function bytes(res: Response, limit = 15_000_000) {
	const len = Number(res.headers.get("content-length") ?? 0);
	if (len > limit) throw new Error(`File too large (${Math.round(len / 1e6)} MB)`);
	const buf = Buffer.from(await res.arrayBuffer());
	if (buf.length > limit) throw new Error("File too large");
	return buf;
}

async function getText(url: string, signal?: AbortSignal) {
	const res = await get(url, signal, true);
	if (res.status === 404) return null;
	return (await bytes(res, 8_000_000)).toString("utf8");
}

const getJson = async (url: string, signal?: AbortSignal) => JSON.parse((await getText(url, signal)) ?? "null");

const unescape = (s: string) =>
	s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

// ---------------------------------------------------------------------------
// Storyset

const STORYSET = "https://storyset.com";
const CARD_RE =
	/<a href="(\/illustration\/([^/"]+)\/([^"/]+))"\s+title="([^"]+)"[^>]*data-testid="vector-illustration">([\s\S]*?)<\/a>/g;
const IMG_RE = /<img[^>]+(?:src|data-src)="(https:\/\/stories\.freepiklabs\.com\/[^"]+)"/;
const OG_RE = /<meta[^>]+(?:property|name)="og:image"[^>]+content="([^"]+)"|<meta[^>]+content="([^"]+)"[^>]+(?:property|name)="og:image"/;
const SVG_ASSET_RE = /https:\/\/stories\.freepiklabs\.com\/storage\/\d+\/[^\s"'<>]+\.svg/gi;

interface Card {
	title: string;
	slug: string;
	style: string;
	svg: string | null;
}

export function parseCards(html: string): Card[] {
	const out: Card[] = [];
	const seen = new Set<string>();
	for (const m of html.matchAll(CARD_RE)) {
		if (seen.has(m[1])) continue;
		seen.add(m[1]);
		const img = m[5].match(IMG_RE)?.[1] ?? null;
		out.push({ title: unescape(m[4]), slug: m[2], style: m[3], svg: img?.toLowerCase().endsWith(".svg") ? img : null });
	}
	return out;
}

async function storysetOnce(query: string, signal?: AbortSignal) {
	return parseCards((await getText(`${STORYSET}/search?q=${encodeURIComponent(query)}`, signal)) ?? "");
}

/** Storyset matches whole phrases only; when a phrase finds nothing, its words are tried one by one. */
async function storysetSearch(query: string, signal?: AbortSignal) {
	const results = await storysetOnce(query.trim(), signal);
	const words = [...new Set(query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2))];
	if (results.length || words.length < 2) return results;
	const seen = new Set<string>();
	for (const w of words.sort((a, b) => b.length - a.length)) {
		for (const r of await storysetOnce(w, signal)) {
			const key = `${r.slug}/${r.style}`;
			if (!seen.has(key)) {
				seen.add(key);
				results.push(r);
			}
		}
		if (results.length >= 60) break;
	}
	return results;
}

async function storysetAsset(slug: string, style: string, format: "svg" | "png", signal?: AbortSignal) {
	const page = `${STORYSET}/illustration/${encodeURIComponent(slug)}/${encodeURIComponent(style)}`;
	const html = await getText(page, signal);
	if (html === null) throw new Error(`No Storyset illustration "${slug}" in style "${style}"`);
	if (format === "png") {
		const og = html.match(OG_RE);
		const png = og ? (og[1] ?? og[2]) : null;
		if (!png) throw new Error(`No PNG for ${slug}/${style}`);
		return png;
	}
	// The page shows the illustration in every style as cards; the matching card has the right SVG.
	const card = parseCards(html).find((c) => c.slug === slug && c.style === style && c.svg);
	if (card?.svg) return card.svg;
	const urls = [...new Set(html.match(SVG_ASSET_RE) ?? [])];
	const key = slug.replace(/[^a-z0-9]/gi, "").toLowerCase();
	const svg = urls.find((u) => basename(u).replace(/[^a-z0-9]/gi, "").toLowerCase().includes(key)) ?? urls[0];
	if (!svg) throw new Error(`No SVG for ${slug}/${style}`);
	return svg;
}

// ---------------------------------------------------------------------------
// Logos: Simple Icons catalogue (cached), svgl search

let simpleIcons: { title: string; slug: string; hex: string; aliases?: any }[] | null = null;

async function simpleIconsList(signal?: AbortSignal) {
	if (!simpleIcons) {
		const data = await getJson("https://cdn.jsdelivr.net/npm/simple-icons@latest/data/simple-icons.json", signal);
		simpleIcons = Array.isArray(data) ? data : (data?.icons ?? []);
	}
	return simpleIcons!;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

async function logoSearch(query: string, limit: number, signal?: AbortSignal): Promise<Found[]> {
	const out: (Found & { score: number })[] = [];
	const q = squash(query);
	const rank = (names: string[]) => {
		const n = names.map(squash);
		return n.some((x) => x === q) ? 0 : n.some((x) => x.startsWith(q)) ? 1 : n.some((x) => x.includes(q)) ? 2 : 3;
	};
	try {
		const svgl = await getJson(`https://api.svgl.app?search=${encodeURIComponent(query)}`, signal);
		for (const l of Array.isArray(svgl) ? svgl : []) {
			const score = rank([l.title]);
			const routes = typeof l.route === "string" ? { default: l.route } : (l.route ?? {});
			for (const [variant, url] of Object.entries<string>(routes)) {
				out.push({ id: `svgl:${basename(url)}`, title: `${l.title} (full color${variant === "default" ? "" : `, for ${variant} backgrounds`})`, url, score });
			}
			const mark = typeof l.wordmark === "string" ? { default: l.wordmark } : (l.wordmark ?? {});
			for (const [variant, url] of Object.entries<string>(mark)) {
				out.push({ id: `svgl:${basename(url)}`, title: `${l.title} wordmark${variant === "default" ? "" : ` (${variant})`}`, url, score: score + 0.5 });
			}
		}
	} catch {
		// svgl is optional; Simple Icons still answers.
	}
	const icons = await simpleIconsList(signal).catch(() => []);
	const scored = icons
		.map((i) => ({ i, score: rank([i.title, i.slug, ...(i.aliases?.aka ?? [])]) }))
		.filter((x) => x.score < 3)
		.sort((a, b) => a.score - b.score || a.i.title.length - b.i.title.length);
	for (const { i, score } of scored.slice(0, limit)) {
		out.push({ id: `simpleicons:${i.slug}`, title: `${i.title} (one color, brand #${i.hex})`, url: `https://cdn.simpleicons.org/${i.slug}`, score: score + 0.25 });
	}
	return out
		.filter((x) => x.score < 3)
		.sort((a, b) => a.score - b.score)
		.slice(0, limit)
		.map(({ score: _s, ...f }) => f);
}

// ---------------------------------------------------------------------------
// Fonts

let fontList: any[] | null = null;

/** Well-made families to offer first when someone asks for a category rather than a name. */
const GOOD_FONTS: Record<string, string[]> = {
	"sans-serif": ["inter", "geist", "manrope", "space-grotesk", "dm-sans", "plus-jakarta-sans", "outfit", "figtree", "inter-tight", "sora"],
	serif: ["fraunces", "instrument-serif", "dm-serif-display", "playfair-display", "newsreader", "lora", "source-serif-4", "eb-garamond"],
	monospace: ["jetbrains-mono", "geist-mono", "ibm-plex-mono", "fira-code", "space-mono", "dm-mono"],
	display: ["bricolage-grotesque", "syne", "unbounded", "clash-display", "archivo-black", "bebas-neue"],
	handwriting: ["caveat", "kalam", "patrick-hand", "shadows-into-light"],
};

async function fontSearch(query: string, limit: number, signal?: AbortSignal): Promise<Found[]> {
	fontList ??= (await getJson("https://api.fontsource.org/v1/fonts", signal)) ?? [];
	const q = query.toLowerCase().trim();
	const byCategory = ["serif", "sans-serif", "monospace", "display", "handwriting"].find((c) => q === c || q === c.replace("-", " "));
	const good = byCategory ? GOOD_FONTS[byCategory] : [];
	const order = (f: any) => {
		const g = good.indexOf(f.id);
		return g >= 0 ? g : f.family.toLowerCase() === q ? -1 : 100 + f.family.length;
	};
	const hits = fontList!
		.filter((f) => (byCategory ? f.category === byCategory : f.family.toLowerCase().includes(q) || f.id.includes(q.replace(/\s+/g, "-"))))
		.sort((a, b) => order(a) - order(b))
		.slice(0, limit);
	return hits.map((f) => {
		const weights = (f.weights as number[]).filter((w) => [400, 500, 600, 700].includes(w));
		const css =
			f.type === "google"
				? `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${encodeURIComponent(f.family).replace(/%20/g, "+")}${f.variable ? ":wght@100..900" : `:wght@${(weights.length ? weights : f.weights).join(";")}`}&display=swap">`
				: `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource/${f.id}/index.css">`;
		return {
			id: `font:${f.id}`,
			title: `${f.family} (${f.category}, weights ${f.weights.join("/")}${f.variable ? ", variable" : ""}, ${f.license})`,
			detail: `${css}\n   font-family: "${f.family}", ${f.category === "monospace" ? "monospace" : f.category === "serif" ? "serif" : "sans-serif"};`,
		};
	});
}

// ---------------------------------------------------------------------------
// Search

export async function searchAssets(kind: Kind, query: string, limit: number, style: string | undefined, signal?: AbortSignal): Promise<Found[]> {
	switch (kind) {
		case "illustration": {
			let cards = await storysetSearch(query, signal);
			if (style) cards = cards.filter((c) => c.style === style);
			return cards.slice(0, limit).map((c) => ({ id: `storyset:${c.slug}/${c.style}`, title: `${c.title}, ${c.style} style`, url: c.svg ?? undefined }));
		}
		case "icon": {
			const prefixes = style ? `&prefixes=${encodeURIComponent(style)}` : "";
			const data = await getJson(`https://api.iconify.design/search?query=${encodeURIComponent(query)}&limit=${Math.max(limit, 32)}${prefixes}`, signal);
			return ((data?.icons ?? []) as string[]).slice(0, limit).map((name) => ({ id: `iconify:${name}`, title: name, url: `https://api.iconify.design/${name.replace(":", "/")}.svg` }));
		}
		case "logo":
			return logoSearch(query, limit, signal);
		case "photo": {
			const data = await getJson(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${Math.min(limit, 20)}&mature=false${style === "any" ? "" : "&license_type=commercial"}`, signal);
			return ((data?.results ?? []) as any[]).map((p) => ({
				id: `openverse:${p.id}`,
				title: `${p.title ?? "Untitled"} by ${p.creator ?? "unknown"}`,
				detail: `${p.width ?? "?"}x${p.height ?? "?"} ${p.filetype ?? ""}, CC ${String(p.license ?? "").toUpperCase()} ${p.license_version ?? ""}`.trim(),
				url: p.thumbnail,
			}));
		}
		case "font":
			return fontSearch(query, limit, signal);
	}
}

// ---------------------------------------------------------------------------
// SVG colors

const HEX_RE = /#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])/gi;

const normHex = (h: string) => {
	let s = h.trim().replace(/^#/, "").toLowerCase();
	if (s.length === 3) s = [...s].map((c) => c + c).join("");
	if (!/^[0-9a-f]{6}$/.test(s)) throw new Error(`Not a hex color: ${h}`);
	return `#${s}`;
};

export function palette(svg: string) {
	const counts = new Map<string, number>();
	for (const m of svg.matchAll(HEX_RE)) {
		const c = normHex(m[0]);
		counts.set(c, (counts.get(c) ?? 0) + 1);
	}
	return [...counts].sort((a, b) => b[1] - a[1]).map(([color, count]) => ({ color, count }));
}

/** The artwork's accent: the most used color that is not a gray, near-black or near-white. */
export function mainColor(svg: string) {
	for (const { color } of palette(svg)) {
		const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const l = (max + min) / 2;
		const sat = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
		if (sat > 0.3 && l > 0.2 && l < 0.92) return color;
	}
	return null;
}

/** `mapping` is old hex to new hex; the key "main" stands for the artwork's accent color. */
export function recolor(svg: string, mapping: Record<string, string>) {
	const entries = Object.entries(mapping).flatMap(([from, to]): [string, string][] => {
		if (from.trim().toLowerCase() !== "main") return [[from, to]];
		const main = mainColor(svg);
		return main ? [[main, to]] : [];
	});
	const map = new Map(entries.map(([from, to]) => [normHex(from), normHex(to)]));
	const stats: Record<string, number> = Object.fromEntries([...map.keys()].map((k) => [k, 0]));
	const out = svg.replace(HEX_RE, (raw) => {
		const to = map.get(normHex(raw));
		if (!to) return raw;
		stats[normHex(raw)]++;
		return to;
	});
	return { svg: out, stats };
}

function recolorNote(stats: Record<string, number>) {
	const hits = Object.entries(stats);
	if (!hits.length || hits.every(([, n]) => n === 0)) return ' (colors unchanged: none of them are in this file; try {"main": "#hex"} or svg_colors)';
	return ` (recolored ${hits.map(([c, n]) => `${c} x${n}`).join(", ")})`;
}

// ---------------------------------------------------------------------------
// Download

const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "") || "asset";

/** Resolves a path the model gave against the project; `~` works, relative paths stay in the project. */
function inProject(cwd: string, path: string) {
	const p = path.trim();
	const expanded = p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
	return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

interface Resolved {
	url: string;
	name: string;
	kind: Kind;
	credit?: string;
}

async function resolveId(id: string, format: "svg" | "png", color: string | undefined, signal?: AbortSignal): Promise<Resolved> {
	const [source, ...rest] = id.split(":");
	const ref = rest.join(":");
	const hex = color ? normHex(color) : undefined;
	switch (source) {
		case "storyset": {
			const [slug, style = "amico"] = ref.split("/");
			return {
				url: await storysetAsset(slug, style, format, signal),
				name: `${slug}-${style}.${format}`,
				kind: "illustration",
				credit: `"${slug}" (${style}) illustration by Storyset, https://storyset.com/illustration/${slug}/${style}`,
			};
		}
		case "iconify": {
			const [prefix, name] = ref.split(":");
			if (!prefix || !name) throw new Error(`Icon ids look like iconify:lucide:rocket, not ${id}`);
			const q = hex ? `?color=${encodeURIComponent(hex)}` : "";
			return { url: `https://api.iconify.design/${prefix}/${name}.svg${q}`, name: `${prefix}-${name}.svg`, kind: "icon" };
		}
		case "simpleicons":
			return { url: `https://cdn.simpleicons.org/${ref}${hex ? `/${hex.slice(1)}` : ""}`, name: `${ref}.svg`, kind: "logo" };
		case "svgl":
			return { url: `https://svgl.app/library/${ref}`, name: ref, kind: "logo" };
		case "openverse": {
			const p = await getJson(`https://api.openverse.org/v1/images/${encodeURIComponent(ref)}/`, signal);
			if (!p?.url) throw new Error(`No Openverse image ${ref}`);
			const ext = (p.filetype || extname(new URL(p.url).pathname).slice(1) || "jpg").toLowerCase();
			return { url: p.url, name: `${safeName((p.title ?? "photo").slice(0, 40))}-${ref.slice(0, 8)}.${ext}`, kind: "photo", credit: p.attribution };
		}
		case "font":
			throw new Error("Fonts are loaded with the CSS link asset_search returns; there is nothing to download.");
		default:
			throw new Error(`Unknown asset id ${id}. Use an id from asset_search.`);
	}
}

async function saveAsset(r: Resolved, dir: string, filename: string | undefined, colors: Record<string, string> | undefined, signal?: AbortSignal) {
	const res = await get(r.url, signal);
	let data = await bytes(res);
	let note = "";
	const isSvg = r.url.toLowerCase().split("?")[0].endsWith(".svg") || (res.headers.get("content-type") ?? "").includes("svg") || r.name.endsWith(".svg");
	if (r.kind === "photo" && !(res.headers.get("content-type") ?? "image/").startsWith("image/")) throw new Error("The photo link did not return an image");
	if (colors && Object.keys(colors).length) {
		if (!isSvg) throw new Error("Colors can only be changed in SVG files");
		const out = recolor(data.toString("utf8"), colors);
		data = Buffer.from(out.svg, "utf8");
		note = recolorNote(out.stats);
	}
	mkdirSync(dir, { recursive: true });
	const path = join(dir, safeName(filename || r.name));
	writeFileSync(path, data);
	if (r.credit) {
		const credits = join(dir, "CREDITS.md");
		const line = `- ${basename(path)}: ${r.credit}\n`;
		if (!existsSync(credits) || !readFileSync(credits, "utf8").includes(line)) appendFileSync(credits, line);
	}
	return { path, bytes: data.length, note, credit: r.credit };
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: undefined });

// ---------------------------------------------------------------------------
// Tools

export const ASSET_TOOLS = ["asset_search", "asset_download", "svg_colors"];

export function assetTools(cwd: () => string) {
	return [
		{
			name: "asset_search",
			label: "Find design assets",
			description:
				"Find free assets for the pages and apps you build. kind: illustration (Storyset scenes for heroes, empty states, onboarding; " +
				`style filters ${ILLUSTRATION_STYLES.join("/")}), icon (Iconify: 200k icons; style filters the set, e.g. lucide, tabler, ph, mdi, material-symbols), ` +
				"logo (brand logos: full color from svgl, one color from Simple Icons), photo (openly licensed photos from Openverse, free for commercial use unless style is any), " +
				"font (font families or a category like serif; returns the CSS to load them). Results carry ids for asset_download.",
			promptSnippet: "asset_search: find illustrations, icons, brand logos, photos and fonts for a design",
			promptGuidelines: [
				"When a page or app needs visuals, use real assets: asset_search + asset_download for illustrations, icons, brand logos and photos instead of hand-drawn SVG, emoji or placeholder boxes; recolor SVGs to the design's accent and keep the credits the tool writes.",
			],
			parameters: Type.Object({
				kind: Type.String({ description: KINDS.join(" | ") }),
				query: Type.String({ description: "What to find, in English: 'team meeting', 'rocket', 'github', 'coffee shop', 'grotesk'" }),
				style: Type.Optional(Type.String({ description: "illustration style, or icon set prefix" })),
				limit: Type.Optional(Type.Number({ description: "Results (default 10, max 40)" })),
			}),
			async execute(_id: string, p: { kind: string; query: string; style?: string; limit?: number }, signal?: AbortSignal) {
				const kind = p.kind.toLowerCase().replace(/s$/, "") as Kind;
				if (!KINDS.includes(kind)) throw new Error(`kind must be one of ${KINDS.join(", ")}`);
				const n = Math.min(Math.max(Number(p.limit ?? 10) || 10, 1), 40);
				const found = await searchAssets(kind, p.query, n, p.style?.trim() || undefined, signal);
				if (!found.length) return text(`No ${kind} results for "${p.query}". Try a shorter or broader English word.`);
				const body = found.map((f, i) => `${i + 1}. ${f.title}\n   id: ${f.id}${f.detail ? `\n   ${f.detail}` : ""}${f.url ? `\n   ${f.url}` : ""}`).join("\n");
				return text(`${kind} results for "${p.query}":\n\n${body}`);
			},
		},
		{
			name: "asset_download",
			label: "Download assets",
			description:
				"Save assets into the project by id from asset_search (several at once with ids). " +
				`Default folder: ${DEFAULT_DIR}/<illustrations|icons|logos|photos>/ in the project. ` +
				'color sets a one-color icon or logo (e.g. "#111827"). colors recolors an SVG: {"main": "#10b981"} swaps an illustration\'s accent; exact hex keys work too. ' +
				"format png is for illustrations only. Credits for illustrations and photos are added to CREDITS.md next to the files; show them on the page.",
			promptSnippet: "asset_download: save assets by id into the project, optionally recolored",
			parameters: Type.Object({
				id: Type.Optional(Type.String({ description: "An id from asset_search, e.g. storyset:programmer/amico, iconify:lucide:rocket, simpleicons:github" })),
				ids: Type.Optional(Type.Array(Type.String(), { description: "Several ids" })),
				dir: Type.Optional(Type.String({ description: "Folder relative to the project" })),
				filename: Type.Optional(Type.String({ description: "File name (single id only)" })),
				color: Type.Optional(Type.String({ description: "One color for icons and Simple Icons logos" })),
				colors: Type.Optional(Type.Record(Type.String(), Type.String(), { description: 'SVG color map: old hex or "main" to new hex' })),
				format: Type.Optional(Type.String({ description: "svg (default) or png (illustrations)" })),
			}),
			async execute(
				_id: string,
				p: { id?: string; ids?: string[]; dir?: string; filename?: string; color?: string; colors?: Record<string, string>; format?: string },
				signal?: AbortSignal,
			) {
				const ids = [...(p.ids ?? []), ...(p.id ? [p.id] : [])].map((s) => s.trim()).filter(Boolean);
				if (!ids.length) throw new Error("Give id or ids from asset_search");
				const format = (p.format ?? "svg").toLowerCase() === "png" ? "png" : "svg";
				const saved: string[] = [];
				const failed: string[] = [];
				const credits = new Set<string>();
				for (const id of ids.slice(0, 20)) {
					try {
						const r = await resolveId(id, format, p.color, signal);
						const dir = inProject(cwd(), p.dir?.trim() || join(DEFAULT_DIR, SUBDIR[r.kind]));
						const s = await saveAsset(r, dir, ids.length === 1 ? p.filename : undefined, format === "svg" ? p.colors : undefined, signal);
						saved.push(`${s.path} (${Math.max(1, Math.round(s.bytes / 1024))} KB)${s.note}`);
						if (s.credit) credits.add(s.credit);
					} catch (e) {
						failed.push(`${id}: ${(e as Error).message}`);
					}
				}
				if (!saved.length) throw new Error(failed.join("\n"));
				return text(
					[
						`Saved:\n${saved.join("\n")}`,
						failed.length ? `Failed:\n${failed.join("\n")}` : "",
						credits.size ? `Credit these on the page (also in CREDITS.md):\n${[...credits].join("\n")}` : "",
					]
						.filter(Boolean)
						.join("\n\n"),
				);
			},
		},
		{
			name: "svg_colors",
			label: "SVG colors",
			description:
				"Without colors: list the colors of an SVG file (most used first) and its accent. " +
				'With colors: replace them, e.g. {"main": "#e11d48"} or {"#92e3a9": "#e11d48"}, and save (in place unless output is given).',
			promptSnippet: "svg_colors: list or replace the colors in an SVG file",
			parameters: Type.Object({
				path: Type.String({ description: "SVG file in the project" }),
				colors: Type.Optional(Type.Record(Type.String(), Type.String(), { description: 'Old hex or "main" to new hex' })),
				output: Type.Optional(Type.String({ description: "Save the result here instead of overwriting" })),
			}),
			async execute(_id: string, p: { path: string; colors?: Record<string, string>; output?: string }) {
				const src = inProject(cwd(), p.path);
				if (!existsSync(src)) throw new Error(`No such file: ${src}`);
				const svg = readFileSync(src, "utf8");
				if (!p.colors || !Object.keys(p.colors).length) {
					const all = palette(svg);
					const main = mainColor(svg);
					return text(`${all.length} colors in ${p.path}${main ? ` (accent ${main})` : ""}:\n${all.slice(0, 16).map((c) => `${c.color}  x${c.count}`).join("\n")}`);
				}
				const r = recolor(svg, p.colors);
				const out = p.output ? inProject(cwd(), p.output) : src;
				mkdirSync(dirname(out), { recursive: true });
				writeFileSync(out, r.svg, "utf8");
				return text(`Saved ${out}${recolorNote(r.stats)}`);
			},
		},
	];
}

/** For the approval guard: where a call writes, or nothing when it only reads. */
export function assetWriteTargets(toolName: string, input: Record<string, unknown>): string[] {
	if (toolName === "asset_download") return [String(input.dir ?? "").trim() || DEFAULT_DIR];
	if (toolName === "svg_colors" && input.colors && Object.keys(input.colors as object).length) return [String(input.output ?? input.path ?? "")];
	return [];
}

