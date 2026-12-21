import { oaBuildModelOptionGroups, type ModelCategory, type ModelCategoryKind, type ModelOptionGroup } from "./categories";

export interface ModelRadioListOptions {
	container: HTMLElement;
	radioName: string;
	getCurrent(): string;
	getCategories(): ModelCategory[];
	kind: ModelCategoryKind;
	onSelect(value: string): Promise<void> | void;
	buildGroups?(catalog: string[]): ModelOptionGroup[];
	isEligible?(value: string): boolean;
	placeholderLabel?: string;
}

export interface ModelRadioListController {
	setCatalog(catalog: string[]): void;
	repaint(): void;
}

function oaCountLabel(count: number): string {
	return count === 1 ? "1 model" : `${count} models`;
}

/**
 * Renders a single-choice model list with the same collapsible sections and
 * unavailable handling as the category editor, but with radio rows.
 *
 * A stored value the fetched catalog lacks stays listed, checked, and marked
 * unavailable. A fetch never saves a value, and selecting a row saves only
 * the chosen model.
 */
export function renderModelRadioList(options: ModelRadioListOptions): ModelRadioListController {
	const root = options.container.createDiv({ cls: "open-agent-model-picker" });
	const openGroups = new Set<string>();
	const placeholderLabel = options.placeholderLabel ?? "— select a model —";
	let catalog: string[] | null = null;
	let filterText = "";

	const render = (): void => {
		root.empty();
		const current = options.getCurrent().trim();
		const catalogLoaded = catalog !== null;
		const fetched = catalog ?? [];
		const groups = catalogLoaded && fetched.length > 0
			? (options.buildGroups
				? options.buildGroups(fetched)
				: oaBuildModelOptionGroups(fetched, options.getCategories(), options.kind))
			: [];
		const currentInGroups =
			current !== "" && groups.some((group) => group.options.some((option) => option.value === current));
		const isStale = (value: string): boolean => {
			if (!value || !catalogLoaded) return false;
			if (!fetched.includes(value)) return true;
			return Boolean(options.isEligible && !options.isEligible(value));
		};
		const currentStale = current !== "" && isStale(current);

		const currentLine = root.createDiv({ cls: "open-agent-model-picker-current" });
		currentLine.appendText("Current: ");
		currentLine.createEl("span", {
			cls: "open-agent-model-picker-current-value",
			text: current || placeholderLabel,
		});
		if (currentStale) currentLine.addClass("open-agent-model-picker-current-unavailable");

		const rows: Array<{ value: string; row: HTMLElement }> = [];
		const makeRow = (parent: HTMLElement, value: string, label: string, available: boolean): void => {
			const row = parent.createEl("label", { cls: "open-agent-category-row open-agent-model-picker-row" });
			const radio = row.createEl("input", { cls: "open-agent-category-radio open-agent-model-picker-radio" });
			radio.type = "radio";
			radio.name = options.radioName;
			radio.value = value;
			radio.checked = value === current;
			radio.disabled = !available;
			if (!available) row.addClass("open-agent-model-option-unavailable");
			radio.addEventListener("change", () => {
				if (!available || !value) return;
				void (async () => {
					await options.onSelect(value);
					render();
				})();
			});
			row.createEl("span", { cls: "open-agent-category-row-label", text: label });
			rows.push({ value, row });
		};

		const filter = root.createEl("input", {
			cls: "open-agent-category-filter open-agent-model-picker-filter",
			attr: { placeholder: "Filter models" },
		});
		filter.type = "text";
		filter.value = filterText;
		const applyFilter = (): void => {
			const text = filterText.trim().toLowerCase();
			for (const { value, row } of rows) {
				if (value.toLowerCase().includes(text)) row.removeClass("open-agent-category-row-hidden");
				else row.addClass("open-agent-category-row-hidden");
			}
		};
		filter.addEventListener("change", () => {
			filterText = filter.value;
			applyFilter();
		});
		filter.addEventListener("input", () => {
			filterText = filter.value;
			applyFilter();
		});

		let pseudoList: HTMLElement | null = null;
		const addPseudoRow = (value: string, label: string, available: boolean): void => {
			if (!pseudoList) pseudoList = root.createDiv({ cls: "open-agent-category-list open-agent-model-picker-pseudo" });
			makeRow(pseudoList, value, label, available);
		};

		if (!current) {
			addPseudoRow("", placeholderLabel, false);
		} else if (!catalogLoaded) {
			addPseudoRow(current, current, true);
		} else if (!currentInGroups) {
			addPseudoRow(current, current, !currentStale);
		}

		for (const group of groups) {
			const details = root.createEl("details", { cls: "open-agent-category open-agent-model-picker-group" });
			details.open = openGroups.has(group.label);
			details.addEventListener("toggle", () => {
				if (details.open) openGroups.add(group.label);
				else openGroups.delete(group.label);
			});
			const summary = details.createEl("summary");
			summary.createEl("span", { cls: "open-agent-category-name", text: group.label });
			summary.createEl("span", { cls: "open-agent-category-count", text: oaCountLabel(group.options.length) });
			const body = details.createDiv({ cls: "open-agent-category-body" });
			const list = body.createDiv({ cls: "open-agent-category-list" });
			for (const option of group.options) {
				const eligible = !options.isEligible || options.isEligible(option.value);
				const available = option.available && eligible && !(option.value === current && currentStale);
				makeRow(list, option.value, option.value, available);
			}
		}

		applyFilter();
	};

	render();

	return {
		setCatalog(next: string[]): void {
			catalog = [...next];
			render();
		},
		repaint(): void {
			render();
		},
	};
}
