import { Notice, Plugin, TFile, type WorkspaceLeaf, debounce, normalizePath } from "obsidian";
import { TaskBaseSettingTab } from "./settings";
import { type TaskBaseSettings, migrateSettings } from "./settingsData";
import { TaskRepository } from "./model/taskRepository";
import { defaultBasePath, renderTaskBase } from "./model/baseFile";
import { AssetRepository } from "./model/assetRepository";
import { type Task, hasCorruptDate, readBody, readTask, writeTask } from "./model/task";
import type { BodyParts } from "./model/frontmatter";
import { isRecurring, nextDue } from "./recurrence";
import { todayISO } from "./dates";
import { CreateAssetModal } from "./ui/CreateAssetModal";
import { CreateTaskModal } from "./ui/CreateTaskModal";
import { EditTaskModal } from "./ui/EditTaskModal";
import { CompleteTaskModal } from "./ui/CompleteTaskModal";
import { FrequencyModal } from "./ui/FrequencyModal";
import { RescheduleOverdueModal } from "./ui/RescheduleOverdueModal";
import { SetAssetModal } from "./ui/SetAssetModal";
import { TaskSuggestModal } from "./ui/TaskSuggestModal";
import { TASK_VIEW_TYPE, TaskListView } from "./ui/TaskListView";

/** The `type` values whose notes the pane and the asset picker show. */
function isTrackedType(type: unknown): boolean {
	return type === "task" || type === "asset";
}

export default class TaskBasePlugin extends Plugin {
	settings!: TaskBaseSettings;
	repository!: TaskRepository;
	assets!: AssetRepository;
	/**
	 * Paths of every task and asset note, as of the last refresh.
	 *
	 * The frontmatter on a change event says what a note *is*; this says what
	 * it *was*, which is what catches a note that has just stopped being a task
	 * or been deleted — events whose cache no longer carries the type.
	 */
	private tracked = new Set<string>();

	async onload(): Promise<void> {
		await this.loadSettings();
		this.repository = new TaskRepository(this.app, () => this.settings.excludedFolders);
		this.assets = new AssetRepository(this.app);

		this.registerView(TASK_VIEW_TYPE, (leaf: WorkspaceLeaf) => new TaskListView(leaf, this));

		this.addRibbonIcon("list-checks", "Tasks", () => void this.activateView());

		this.addCommand({
			id: "create-task",
			name: "Create task",
			callback: () => this.openCreateTaskModal(),
		});

		this.addCommand({
			id: "complete-task",
			name: "Complete task",
			callback: () => this.withTask("Complete which task?", (task) => this.completeTask(task)),
		});

		this.addCommand({
			id: "edit-task",
			name: "Edit task",
			callback: () => this.withTask("Edit which task?", (task) => this.openEditTaskModal(task)),
		});

		this.addCommand({
			id: "edit-frequency",
			name: "Edit repeat rule",
			callback: () =>
				this.withTask("Set the repeat rule on which task?", (task) => {
					new FrequencyModal(this.app, task.frequency, async (frequency) => {
						// Clearing writes null, not "". An empty string is not null to
						// Bases, and a frequency != null filter would then match this
						// one-time task and quietly return the wrong rows.
						try {
							await writeTask(this.app, task.file, { frequency });
						} catch (e) {
							new Notice(`Could not set the repeat rule: ${e instanceof Error ? e.message : String(e)}`);
							return;
						}
						new Notice(frequency ? `Repeat set: ${frequency}` : "Repeat cleared");
						this.refreshViews();
					}).open();
				}),
		});

		this.addCommand({
			id: "set-asset",
			name: "Set asset",
			callback: () =>
				this.withTask("Set the asset on which task?", (task) => {
					new SetAssetModal(this.app, task, this.settings, this.assets, () =>
						this.refreshViews(),
					).open();
				}),
		});

		this.addCommand({
			id: "create-asset",
			name: "Create asset note",
			// Reachable without a task in hand, so an inventory can be stocked up
			// front rather than one chore at a time. Unlike the + inside the asset
			// picker this opens the note, because here there is nothing else to
			// do with it and nothing in front of it.
			callback: () => {
				new CreateAssetModal(this.app, {
					folder: this.settings.assetFolder,
					assets: this.assets,
					onCreated: (file) => void this.app.workspace.getLeaf(false).openFile(file),
				}).open();
			},
		});

		this.addCommand({
			id: "recompute-due",
			name: "Recompute due date from repeat rule",
			callback: () =>
				this.withTask("Recompute the due date on which task?", async (task) => {
					if (!isRecurring(task.frequency)) {
						new Notice(`"${task.name}" does not repeat, so it has no rule to compute from.`);
						return;
					}
					const anchor = task.lastDone ?? todayISO();
					const due = nextDue(task.frequency, anchor);
					if (!due) {
						new Notice(`Could not read the repeat rule on "${task.name}".`);
						return;
					}
					try {
						await writeTask(this.app, task.file, { due });
					} catch (e) {
						new Notice(`Could not set the due date: ${e instanceof Error ? e.message : String(e)}`);
						return;
					}
					new Notice(`${task.name} — due ${due} (from ${anchor})`);
					this.refreshViews();
				}),
		});

		this.addCommand({
			id: "reschedule-overdue",
			name: "Reschedule overdue tasks",
			callback: () => this.openRescheduleOverdueModal(),
		});

		this.addCommand({
			id: "open-base",
			name: "Open base file",
			callback: () => void this.openOrCreateBase(),
		});

		this.addCommand({
			id: "open-task-view",
			name: "Open task list",
			callback: () => void this.activateView(),
		});

		this.addSettingTab(new TaskBaseSettingTab(this.app, this));

		const refresh = debounce(() => {
			// Any of these can add, rename or remove an asset note, which would
			// leave the picker offering notes that no longer exist.
			this.assets.invalidate();
			this.refreshViews();
		}, 400, true);
		// Only changes to task and asset notes redraw the pane. Every metadata
		// change in the vault fires these, so redrawing on all of them rebuilt
		// the pane after each pause in typing in any note at all.
		this.registerEvent(
			this.app.metadataCache.on("changed", (file, _data, cache) => {
				if (isTrackedType(cache.frontmatter?.type) || this.touchesTracked(file.path)) refresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (this.touchesTracked(file.path)) refresh();
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				const type: unknown =
					file instanceof TFile
						? this.app.metadataCache.getFileCache(file)?.frontmatter?.type
						: undefined;
				if (isTrackedType(type) || this.touchesTracked(oldPath)) refresh();
			}),
		);

		this.app.workspace.onLayoutReady(() => {
			this.trackPaths();
			if (this.settings.openViewOnStart) void this.activateView();
		});
	}

	private trackPaths(): void {
		this.tracked = new Set([
			...this.repository.all().map((t) => t.file.path),
			...this.assets.all().map((f) => f.path),
		]);
	}

	/** True for a tracked note, or a folder with one beneath it. */
	private touchesTracked(path: string): boolean {
		if (this.tracked.has(path)) return true;
		const prefix = `${path}/`;
		for (const p of this.tracked) if (p.startsWith(prefix)) return true;
		return false;
	}

	onunload(): void {
		// Leaves are left in place; Obsidian detaches views of unloaded plugins.
	}

	async loadSettings(): Promise<void> {
		// migrateSettings, not Object.assign: a retired key from an older
		// version would otherwise ride along in memory and be written back to
		// disk on the next save.
		this.settings = migrateSettings(await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	refreshViews(): void {
		this.trackPaths();
		for (const leaf of this.app.workspace.getLeavesOfType(TASK_VIEW_TYPE)) {
			const view = leaf.view;
			if (view instanceof TaskListView) view.render();
		}
	}

	/**
	 * Show the task pane, building its view if the workspace only restored a
	 * shell of it.
	 *
	 * Obsidian defers sidebar views: a leaf saved in the layout comes back with
	 * the right state type but **no view behind it**, and `revealLeaf` alone
	 * happily reveals that empty shell — a blank pane, no error, nothing in the
	 * console. `setViewState` does not help either, because the state type is
	 * already correct so there is nothing for it to change. `loadIfDeferred` is
	 * the call that actually constructs the view.
	 */
	async activateView(): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(TASK_VIEW_TYPE)[0];

		if (!leaf) {
			const right = workspace.getRightLeaf(false);
			if (!right) return;
			leaf = right;
			await leaf.setViewState({ type: TASK_VIEW_TYPE, active: true });
		}

		await leaf.loadIfDeferred();
		await workspace.revealLeaf(leaf);
	}

	/**
	 * Open the task base, creating it first when there isn't one.
	 *
	 * The pane shows this button unconditionally: a base is optional — the pane
	 * reads the metadata cache and works without one — but hiding the button
	 * when no base exists meant the one thing that would give you a base was
	 * invisible until you already had it.
	 *
	 * The generated filters are built from `excludedFolders`, so a base made
	 * here agrees with the pane by construction rather than by coincidence.
	 */
	async openOrCreateBase(): Promise<void> {
		const { vault, workspace } = this.app;
		const configured = this.settings.basePath.trim();
		const path = normalizePath(configured || defaultBasePath(this.settings.taskFolder));

		let file = vault.getAbstractFileByPath(path);

		if (!(file instanceof TFile)) {
			try {
				const folder = path.split("/").slice(0, -1).join("/");
				if (folder && !vault.getFolderByPath(folder)) await vault.createFolder(folder);
				file = await vault.create(
					path,
					renderTaskBase({ excludedFolders: this.settings.excludedFolders }),
				);
				new Notice(`Created ${path}`);
			} catch (e) {
				new Notice(`Could not create the base: ${e instanceof Error ? e.message : String(e)}`);
				return;
			}

			if (configured !== path) {
				this.settings.basePath = path;
				await this.saveSettings();
			}
			this.refreshViews();
		}

		if (file instanceof TFile) await workspace.getLeaf(false).openFile(file);
	}

	/** Shared by the "Create task" command and the task pane's New task button. */
	openCreateTaskModal(): void {
		new CreateTaskModal(this.app, this.settings, this.repository.categories(), this.assets, (file: TFile) => {
			this.refreshViews();
			void this.app.workspace.getLeaf(false).openFile(file);
		}).open();
	}

	/**
	 * Shared by the "Reschedule overdue tasks" command and the button on the
	 * task pane's Overdue heading.
	 *
	 * The tasks are the pane's own Overdue bucket, so the list the modal offers
	 * to move is the list that section shows.
	 */
	openRescheduleOverdueModal(): void {
		const overdue = this.repository.buckets().overdue;
		if (!overdue.length) {
			new Notice("Nothing is overdue.");
			return;
		}
		new RescheduleOverdueModal(this.app, overdue, () => this.refreshViews()).open();
	}

	/**
	 * Shared by the "Edit task" command and the task pane's context menu.
	 *
	 * The body is read before the modal opens rather than loaded into it after.
	 * A notes box that fills in a frame or two late is a box you can be typing
	 * into when it does, and the read is off Obsidian's cache.
	 */
	async openEditTaskModal(task: Task): Promise<void> {
		let body: BodyParts;
		try {
			body = await readBody(this.app, task.file, this.settings.logHeading);
		} catch (e) {
			// Worth saying rather than opening a notes box that silently claims
			// the note is empty and offers to save that over it.
			new Notice(`Could not read the note body: ${e instanceof Error ? e.message : String(e)}`);
			return;
		}
		new EditTaskModal(
			this.app,
			task,
			body,
			this.settings,
			this.repository.categories(),
			this.assets,
			() => this.refreshViews(),
		).open();
	}

	private completeTask(task: Task): void {
		new CompleteTaskModal(this.app, task, this.settings, () => this.refreshViews()).open();
	}

	/** Act on the active note when it is a task, otherwise offer a picker. */
	private withTask(prompt: string, action: (task: Task) => void | Promise<void>): void {
		const file = this.app.workspace.getActiveFile();
		if (file) {
			const task = this.activeTask(file);
			if (task) {
				void action(task);
				return;
			}
		}
		const open = this.repository.all().filter((t) => !t.done);
		if (!open.length) {
			new Notice("No open tasks found. A note is a task once it carries type: task.");
			return;
		}
		new TaskSuggestModal(this.app, TaskRepository.rank(open), (t) => void action(t), prompt).open();
	}

	private activeTask(file: TFile): Task | null {
		const task = readTask(this.app, file);
		if (task && hasCorruptDate(this.app, file)) {
			// due or last done holds something that is not a date. Comparisons
			// against it return false rather than raising, so the task would
			// silently never show as overdue.
			new Notice(
				`"${task.name}" has a non-date value in due or last done. Fix it in the note; date maths on it will not work.`,
			);
		}
		return task;
	}
}

