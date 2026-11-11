import { type App, type TFile } from "obsidian";
import { type Task, readTask } from "./task";
import { type ISODate, todayISO } from "../dates";
import { isInExcludedFolder } from "../settingsData";
import { type Buckets, bucketTasks, rankTasks } from "./buckets";

export type { Buckets } from "./buckets";

/**
 * Finding tasks.
 *
 * Bases exposes no documented plugin API, so this does not query
 * `tasks/task base.base`. It walks the vault and re-implements the base's two
 * filter clauses against the metadata cache:
 *
 *     type == "task"   and   !file.inFolder("Templates")
 *
 * That is a seam: if the `.base` file's filters change, this must change with
 * it. The buckets in `./buckets` likewise mirror the base's saved views by hand.
 */

export class TaskRepository {
	constructor(
		private app: App,
		private getExcludedFolders: () => string[],
	) {}

	private isExcluded(file: TFile): boolean {
		return isInExcludedFolder(file.path, this.getExcludedFolders());
	}

	/** Every note carrying `type: task`, minus the template folder. */
	all(): Task[] {
		const out: Task[] = [];
		for (const file of this.app.vault.getMarkdownFiles()) {
			if (this.isExcluded(file)) continue;
			const task = readTask(this.app, file);
			if (task) out.push(task);
		}
		return out;
	}

	/** A task for a specific file, or null if the note is not one. */
	get(file: TFile): Task | null {
		return readTask(this.app, file);
	}

	/** Tasks ordered by due date, then priority, then name. */
	static rank(tasks: Task[]): Task[] {
		return rankTasks(tasks);
	}

	buckets(today: ISODate = todayISO()): Buckets {
		return bucketTasks(this.all(), today);
	}

	/** Distinct category values already in use, for the create modal. */
	categories(): string[] {
		const seen = new Set<string>();
		for (const t of this.all()) if (t.category) seen.add(t.category);
		return [...seen].sort();
	}
}
