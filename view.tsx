/** @jsxImportSource @oh-my-pi/pi-tui */
import type { ExtensionRender, ExtensionTheme } from "@oh-my-pi/pi-coding-agent";
import { signal } from "@oh-my-pi/pi-tui";
import { truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import type { TurnEntry } from "./index.ts";

export interface PanelKey {
	readonly id: string;
	readonly kind?: string;
}

export interface PanelMouseEvent {
	readonly row: number;
	readonly col: number;
	readonly button?: string;
	readonly action?: string;
}

export interface TurnPanelOptions {
	readonly theme: ExtensionTheme;
	readonly turns: readonly TurnEntry[];
	readonly initialIndex: number;
	readonly fullscreen: boolean;
	readonly maxListRows: number;
	readonly requestRender: () => void;
	readonly matchesKey: (key: PanelKey, action: string) => boolean;
	readonly done: (result: number | undefined) => void;
}

const DEFAULT_PANEL_WIDTH = 46;

function padVisible(text: string, width: number): string {
	const current = visibleWidth(text);
	if (current >= width) return text;
	return text + " ".repeat(width - current);
}

export function makeTurnPanel(options: TurnPanelOptions): ExtensionRender {
	const { theme, turns, fullscreen, maxListRows, matchesKey, requestRender } = options;

	let selected = Math.max(0, Math.min(options.initialIndex, turns.length - 1));
	let filter = "";
	let matches: readonly TurnEntry[] = turns;
	let finished = false;
	let lastWindow = { start: 0, count: 0 };
	const revision = signal(0);

	function refresh(): void {
		revision.set(revision() + 1);
		requestRender();
	}

	function finish(result: number | undefined): void {
		if (finished) return;
		finished = true;
		options.done(result);
	}

	function color(token: string, text: string): string {
		try {
			return theme.fg(token, text);
		} catch {
			return text;
		}
	}

	function selectedMatchPosition(): number {
		if (matches.length === 0) return 0;
		const pos = matches.findIndex(match => match.index === selected);
		return pos >= 0 ? pos : 0;
	}

	function applyFilter(): void {
		const query = filter.trim().toLowerCase();
		if (!query) {
			matches = turns;
		} else {
			const terms = query.split(/\s+/).filter(Boolean);
			matches = turns.filter(turn => {
				const haystack = `${turn.index + 1} ${turn.label}`.toLowerCase();
				return terms.every(term => haystack.includes(term));
			});
		}
		if (matches.length > 0 && !matches.some(match => match.index === selected)) {
			selected = matches[0]!.index;
		}
	}

	function moveToMatchPosition(position: number, wrap: boolean): void {
		if (matches.length === 0) return;
		let next = position;
		if (wrap) next = ((next % matches.length) + matches.length) % matches.length;
		else next = Math.max(0, Math.min(matches.length - 1, next));
		selected = matches[next]!.index;
		refresh();
	}

	function moveBy(delta: number, wrap: boolean): void {
		if (matches.length === 0) return;
		moveToMatchPosition(selectedMatchPosition() + delta, wrap);
	}

	function appendFilter(text: string): void {
		filter += text;
		applyFilter();
		refresh();
	}

	function popFilter(): void {
		const chars = Array.from(filter);
		if (chars.length === 0) return;
		chars.pop();
		filter = chars.join("");
		applyFilter();
		refresh();
	}

	function onKey(key: PanelKey): boolean {
		if (finished || key.kind === "release") return false;
		const id = key.id;
		const isCancel =
			id === "escape" ||
			id === "ctrl+c" ||
			matchesKey(key, "tui.select.cancel") ||
			matchesKey(key, "app.interrupt");
		if (isCancel) {
			if (filter && id !== "ctrl+c") {
				filter = "";
				applyFilter();
				refresh();
				return true;
			}
			finish(undefined);
			return true;
		}
		if (id === "enter" || matchesKey(key, "tui.select.confirm")) {
			if (matches.length > 0) finish(selected);
			return true;
		}
		if (id === "up" || matchesKey(key, "tui.select.up")) {
			moveBy(-1, true);
			return true;
		}
		if (id === "down" || matchesKey(key, "tui.select.down")) {
			moveBy(1, true);
			return true;
		}
		if (id === "pageUp" || matchesKey(key, "tui.select.pageUp")) {
			moveBy(-Math.max(1, maxListRows - 1), false);
			return true;
		}
		if (id === "pageDown" || matchesKey(key, "tui.select.pageDown")) {
			moveBy(Math.max(1, maxListRows - 1), false);
			return true;
		}
		if (id === "home") {
			moveToMatchPosition(0, false);
			return true;
		}
		if (id === "end") {
			moveToMatchPosition(matches.length - 1, false);
			return true;
		}
		if (id === "backspace") {
			popFilter();
			return true;
		}
		if (id === "space" || id === " ") {
			appendFilter(" ");
			return true;
		}
		if (id.length === 1 && id.charCodeAt(0) >= 32) {
			appendFilter(id);
			return true;
		}
		return false;
	}

	function onMouse(event: PanelMouseEvent): boolean {
		if (finished) return false;
		if (event.action === "press" && event.button === "wheel-up") {
			moveBy(-1, false);
			return true;
		}
		if (event.action === "press" && event.button === "wheel-down") {
			moveBy(1, false);
			return true;
		}
		if (event.button === "left" && event.action === "press") {
			const listRow = event.row - 1;
			if (listRow >= 0 && listRow < lastWindow.count) {
				const match = matches[lastWindow.start + listRow];
				if (match) {
					selected = match.index;
					finish(selected);
					return true;
				}
			}
			return true;
		}
		return false;
	}

	function paint(width: number): string[] {
		revision();
		const marginRight = width >= 60 ? 2 : 0;
		const panelWidth = Math.max(12, Math.min(DEFAULT_PANEL_WIDTH, width - marginRight - 2));
		const leftPadWidth = Math.max(0, width - panelWidth - marginRight);
		const innerWidth = Math.max(4, panelWidth - 2);
		const contentWidth = Math.max(2, panelWidth - 4);

		const pos = selectedMatchPosition();
		const start =
			matches.length <= maxListRows
				? 0
				: Math.max(0, Math.min(matches.length - maxListRows, pos - Math.floor(maxListRows / 2)));
		const shown = matches.slice(start, start + maxListRows);
		lastWindow = { start, count: shown.length };

		const filterText = filter.trim();
		const title = filterText ? `会话目录 /${filterText}` : "会话目录";
		const positionText = matches.length > 0 ? `${pos + 1}/${matches.length}` : `0/${matches.length}`;
		const scrollUp = start > 0 ? "↑" : "";
		const scrollDown = start + shown.length < matches.length ? "↓" : "";
		const rightText = `${scrollUp}${positionText}${scrollDown}`;
		const leftLead = "─ ";
		const rightPart = ` ${rightText} ─`;
		const titleBudget = Math.max(1, innerWidth - visibleWidth(leftLead) - 1 - visibleWidth(rightPart));
		const fittedTitle = truncate(title, titleBudget);
		const fillCount = Math.max(
			0,
			innerWidth - visibleWidth(leftLead) - visibleWidth(fittedTitle) - 1 - visibleWidth(rightPart),
		);
		const lines: string[] = [];
		lines.push(`╭${leftLead}${fittedTitle} ${"─".repeat(fillCount)}${rightPart}╮`);

		if (matches.length === 0) {
			lines.push(`│ ${padVisible(color("muted", truncate("（无匹配轮次）", contentWidth)), contentWidth)} │`);
		} else {
			const numWidth = String(turns.length).length;
			const labelBudget = Math.max(1, contentWidth - (numWidth + 4));
			for (const turn of shown) {
				const isSelected = turn.index === selected;
				const num = String(turn.index + 1).padStart(numWidth, " ");
				const prefix = isSelected
					? color("accent", `▸ ${num}. `)
					: `${color("dim", "  ")}${color("muted", `${num}. `)}`;
				const labelText = truncate(turn.label, labelBudget);
				const label = isSelected ? color("accent", labelText) : labelText;
				lines.push(`│ ${padVisible(prefix + label, contentWidth)} │`);
			}
		}

		const hintText = fullscreen
			? filterText
				? "输入筛选 · 回车跳转 · Esc 清空"
				: "↑↓ 选择 · 输入筛选 · 回车跳转 · Esc 关闭"
			: "需 tui.screen: fullscreen 才能跳转";
		const hint = truncate(hintText, contentWidth);
		const hintStyled = fullscreen ? color("dim", hint) : color("warning", hint);
		lines.push(`│ ${padVisible(hintStyled, contentWidth)} │`);
		lines.push(`╰${"─".repeat(innerWidth)}╯`);

		const leftPad = " ".repeat(leftPadWidth);
		return lines.map(line => leftPad + line);
	}

	return <canvas paint={paint} onKey={onKey} onMouse={onMouse} />;
}
