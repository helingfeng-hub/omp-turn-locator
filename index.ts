import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import { makeTurnPanel } from "./view.tsx";

export interface TurnEntry {
	readonly index: number;
	readonly label: string;
}

interface SessionEntryLike {
	readonly type?: unknown;
	readonly id?: unknown;
	readonly firstKeptEntryId?: unknown;
	readonly message?: { readonly role?: unknown; readonly content?: unknown };
}

interface ContentBlockLike {
	readonly type?: unknown;
	readonly text?: unknown;
}

type Anchor = "top" | "tail" | number;

// Default chords bound to app.transcript.top / nextPrompt. The extension feeds
// them to omp's own input pipeline, so jumping uses omp's native transcript
// scrolling instead of duplicating the renderer.
const SEQ_CTRL_HOME = "\x1b[1;5H";
const SEQ_NEXT_PROMPT = "\x1b[6;3~";
const KEY_SEQUENCE_RE = /\x1b\[[0-9;]*[A-Za-z~^]/g;

type TranscriptAction = "previousPrompt" | "nextPrompt" | "top" | "bottom";

function classifyTranscriptSequence(sequence: string): TranscriptAction | undefined {
	switch (sequence) {
		case "\x1b[5;3~":
			return "previousPrompt";
		case "\x1b[6;3~":
			return "nextPrompt";
		case "\x1b[1;5H":
		case "\x1b[7;5~":
		case "\x1b[7^":
			return "top";
		case "\x1b[1;5F":
		case "\x1b[8;5~":
		case "\x1b[8^":
			return "bottom";
		default:
			return undefined;
	}
}

function contentSummary(content: unknown): { text: string; images: number } {
	if (typeof content === "string") return { text: content, images: 0 };
	if (!Array.isArray(content)) return { text: "", images: 0 };
	const parts: string[] = [];
	let images = 0;
	for (const rawBlock of content) {
		if (typeof rawBlock !== "object" || rawBlock === null) continue;
		const block = rawBlock as ContentBlockLike;
		if (block.type === "text" && typeof block.text === "string") {
			parts.push(block.text);
		} else if (block.type === "image") {
			images += 1;
		}
	}
	return { text: parts.join("\n"), images };
}

function cleanLabel(text: string, images: number): string {
	const stripped = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, " ");
	const line =
		stripped
			.split(/\r?\n/)
			.map(part => part.replace(/\s+/g, " ").trim())
			.find(part => part.length > 0) ?? "";
	if (line) return line;
	if (images > 0) return "[图片]";
	return "(空提问)";
}

function extractTurns(rawBranch: readonly unknown[]): TurnEntry[] {
	const branch = rawBranch as readonly SessionEntryLike[];
	// The TUI renders the collapsed compacted tail: entries before the latest
	// compaction's firstKeptEntryId (and through a later reset_boundary) are not
	// on screen, so the prompt-jump keys do not visit them either.
	const indexById = new Map<string, number>();
	branch.forEach((entry, index) => {
		if (typeof entry.id === "string") indexById.set(entry.id, index);
	});
	let startIndex = 0;
	for (let index = 0; index < branch.length; index++) {
		const entry = branch[index]!;
		if (entry.type === "compaction") {
			const keptIndex =
				typeof entry.firstKeptEntryId === "string"
					? indexById.get(entry.firstKeptEntryId)
					: undefined;
			startIndex = Math.max(startIndex, keptIndex !== undefined ? keptIndex : index + 1);
		} else if (entry.type === "reset_boundary") {
			startIndex = Math.max(startIndex, index + 1);
		}
	}
	const turns: TurnEntry[] = [];
	for (let index = startIndex; index < branch.length; index++) {
		const entry = branch[index]!;
		if (entry.type !== "message") continue;
		const message = entry.message;
		if (!message || message.role !== "user") continue;
		const { text, images } = contentSummary(message.content);
		turns.push({ index: turns.length, label: cleanLabel(text, images) });
	}
	return turns;
}

export default function turnLocator(pi: ExtensionAPI): void {
	let turns: TurnEntry[] = [];
	let anchor: Anchor = "tail";
	let panelOpen = false;
	let detachInput: (() => void) | undefined;

	function screenMode(): string {
		try {
			const handle = lookup("tui.screen");
			const value = handle?.get(pi.pi.settings);
			return typeof value === "string" ? value : "inline";
		} catch {
			return "inline";
		}
	}

	function refreshTurns(ctx: ExtensionContext): void {
		let nextTurns: TurnEntry[];
		try {
			nextTurns = extractTurns(ctx.sessionManager.getBranch());
		} catch {
			// Keep the previous snapshot if the session storage is mid-transition.
			return;
		}
		const grew = nextTurns.length > turns.length;
		turns = nextTurns;
		if (grew) {
			// A newly submitted prompt brings the transcript back to the tail.
			anchor = "tail";
		} else if (typeof anchor === "number") {
			if (turns.length === 0) anchor = "tail";
			else anchor = Math.min(anchor, turns.length - 1);
		}
	}

	function moveAnchor(delta: -1 | 1): void {
		const count = turns.length;
		if (count === 0) {
			anchor = "tail";
			return;
		}
		if (delta < 0) {
			if (anchor === "tail") anchor = count - 1;
			else if (anchor === "top") anchor = "top";
			else anchor = anchor > 0 ? anchor - 1 : "top";
		} else if (anchor === "top") {
			anchor = 0;
		} else if (anchor === "tail") {
			anchor = "tail";
		} else {
			anchor = anchor + 1 >= count ? "tail" : anchor + 1;
		}
	}

	function handleTerminalInput(ctx: ExtensionContext, data: string): void {
		if (panelOpen || !data.includes("\x1b[")) return;
		const sequences = data.match(KEY_SEQUENCE_RE);
		if (!sequences) return;
		const actions: TranscriptAction[] = [];
		for (const sequence of sequences) {
			const action = classifyTranscriptSequence(sequence);
			if (action) actions.push(action);
		}
		if (actions.length === 0) return;
		if (screenMode() !== "fullscreen") return;
		refreshTurns(ctx);
		for (const action of actions) {
			if (action === "previousPrompt") moveAnchor(-1);
			else if (action === "nextPrompt") moveAnchor(1);
			else if (action === "top") anchor = "top";
			else anchor = "tail";
		}
	}

	function attachSession(ctx: ExtensionContext): void {
		if (!ctx.hasUI || ctx.mode !== "tui") return;
		if (ctx.agent?.kind !== "main") return;
		refreshTurns(ctx);
		anchor = "tail";
		try {
			detachInput?.();
		} catch {
			// The host already disposed the previous listener after a session switch.
		}
		try {
			detachInput = ctx.ui.onTerminalInput((data: string) => {
				try {
					handleTerminalInput(ctx, data);
				} catch {
					// Input observation must never break typing.
				}
				return undefined;
			});
		} catch {
			detachInput = undefined;
		}
	}

	function initialSelection(): number {
		const count = turns.length;
		if (count === 0) return 0;
		if (anchor === "tail") return count - 1;
		if (anchor === "top") return 0;
		return Math.max(0, Math.min(anchor, count - 1));
	}

	function injectJump(index: number): void {
		const stdin = process.stdin;
		if (stdin.listenerCount("data") === 0) return;
		const sequence = SEQ_CTRL_HOME + SEQ_NEXT_PROMPT.repeat(index + 1);
		stdin.emit("data", Buffer.from(sequence, "utf8"));
	}

	async function openPanel(ctx: ExtensionContext): Promise<void> {
		if (panelOpen || !ctx.hasUI || ctx.mode !== "tui") return;
		if (ctx.agent?.kind !== "main") return;
		refreshTurns(ctx);
		if (turns.length === 0) {
			ctx.ui.notify("当前会话还没有用户提问，暂无可定位轮次", "info");
			return;
		}
		const fullscreen = screenMode() === "fullscreen";
		const panelTurns = turns;
		const startIndex = initialSelection();
		let chosen: number | undefined;
		panelOpen = true;
		try {
			chosen = await ctx.ui.custom<number | undefined>(
				(ui, theme, keybindings, done) =>
					makeTurnPanel({
						theme,
						turns: panelTurns,
						initialIndex: startIndex,
						fullscreen,
						maxListRows: Math.max(3, Math.min(10, ui.size().rows - 8)),
						requestRender: () => ui.requestRender(),
						matchesKey: (key, action) => {
							try {
								return keybindings.matches(key as Parameters<typeof keybindings.matches>[0], action);
							} catch {
								return false;
							}
						},
						done,
					}),
				{ overlay: true, mouse: "click" },
			);
		} catch (error) {
			ctx.ui.notify(`会话目录打开失败：${error instanceof Error ? error.message : String(error)}`, "error");
		} finally {
			panelOpen = false;
		}
		if (typeof chosen !== "number") return;
		if (!fullscreen) {
			ctx.ui.notify("跳转需要全屏模式：在 ~/.omp/agent/config.yml 设置 tui.screen: fullscreen 并重启 omp", "warning");
			return;
		}
		if (process.stdin.listenerCount("data") === 0) {
			ctx.ui.notify("跳转失败：omp 输入通道不可用（可能是不兼容的 omp 更新）", "warning");
			return;
		}
		anchor = chosen;
		ctx.setTimeout(() => {
			try {
				injectJump(chosen);
			} catch {
				// The panel already closed and the session stays usable.
			}
		}, 30);
	}

	pi.registerShortcut("alt+t", {
		description: "打开会话目录，定位到任意用户轮次",
		handler: async ctx => {
			await openPanel(ctx);
		},
	});

	pi.registerCommand("locate", {
		description: "打开会话目录，定位到任意用户轮次",
		handler: async (_args, ctx) => {
			await openPanel(ctx);
		},
	});

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.agent?.kind !== "main") return;
		attachSession(ctx);
	});

	pi.on("session_switch", async (_event, ctx) => {
		if (ctx.agent?.kind !== "main") return;
		attachSession(ctx);
	});

	pi.on("session_branch", async (_event, ctx) => {
		if (ctx.agent?.kind !== "main") return;
		refreshTurns(ctx);
		anchor = "tail";
	});

	pi.on("session_tree", async (_event, ctx) => {
		if (ctx.agent?.kind !== "main") return;
		refreshTurns(ctx);
		anchor = "tail";
	});

	pi.on("session_compact", async (_event, ctx) => {
		if (ctx.agent?.kind !== "main") return;
		refreshTurns(ctx);
		anchor = "tail";
	});

	pi.on("session_clear", async (_event, ctx) => {
		if (ctx.agent?.kind !== "main") return;
		refreshTurns(ctx);
		anchor = "tail";
	});
}
