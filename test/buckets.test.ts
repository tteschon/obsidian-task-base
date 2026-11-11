import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { TFile } from "obsidian";
import { bucketTasks, rankTasks } from "../src/model/buckets";
import type { Task } from "../src/model/task";

/**
 * The pane's sections, with today a Tuesday, 2026-09-22.
 *
 * The promise under test is that the open sections partition the open set:
 * every open task is in exactly one of them. A task in none is invisible in
 * the pane while the footer still counts it; a task in two is counted twice.
 */

const TODAY = "2026-09-22";

function task(name: string, fields: Partial<Omit<Task, "file" | "name">> = {}): Task {
	return {
		file: { basename: name, path: `tasks/${name}.md` } as TFile,
		name,
		done: false,
		due: null,
		created: null,
		priority: "low",
		category: null,
		lastDone: null,
		frequency: null,
		asset: null,
		...fields,
	};
}

const WEEKLY = "FREQ=WEEKLY;BYDAY=MO";

const fixture = [
	task("overdue", { due: "2026-09-01" }),
	task("today", { due: TODAY }),
	task("tomorrow", { due: "2026-09-23" }),
	task("a week out", { due: "2026-09-29" }),
	task("eight days out", { due: "2026-09-30" }),
	task("undated one-time"),
	task("undated recurring", { frequency: WEEKLY }),
	task("undated bad rule", { frequency: "FREQ=FORTNIGHTLY" }),
	task("done one-time", { done: true, due: "2026-09-01" }),
	task("stalled recurring", { done: true, due: "2026-09-01", frequency: WEEKLY }),
];

const OPEN_SECTIONS = ["overdue", "today", "thisWeek", "needsAttention", "later"] as const;
const names = (tasks: Task[]) => tasks.map((t) => t.name);

test("every open task is in exactly one section", () => {
	const buckets = bucketTasks(fixture, TODAY);
	const open = fixture.filter((t) => !t.done);
	for (const t of open) {
		const homes = OPEN_SECTIONS.filter((s) => buckets[s].includes(t));
		assert.equal(homes.length, 1, `${t.name} is in ${homes.join(", ") || "no section"}`);
	}
	const placed = OPEN_SECTIONS.reduce((n, s) => n + buckets[s].length, 0);
	assert.equal(placed, open.length);
});

test("each task lands in the section its due date and rule call for", () => {
	const b = bucketTasks(fixture, TODAY);
	assert.deepEqual(names(b.overdue), ["overdue"]);
	assert.deepEqual(names(b.today), ["today"]);
	assert.deepEqual(names(b.thisWeek), ["tomorrow", "a week out"]);
	assert.deepEqual(names(b.needsAttention), ["undated recurring"]);
	// Undated one-time tasks match no date window, and a bad rule is not a
	// recurring task — both fall to the remainder rather than vanishing.
	assert.deepEqual(names(b.later), ["eight days out", "undated bad rule", "undated one-time"]);
});

test("done tasks stay out of the open sections but are still reported", () => {
	const b = bucketTasks(fixture, TODAY);
	for (const s of OPEN_SECTIONS) {
		assert.ok(!b[s].some((t) => t.done), `a done task is in ${s}`);
	}
	assert.deepEqual(names(b.stalled), ["stalled recurring"]);
	assert.deepEqual(names(b.invalidRule), ["undated bad rule"]);
	assert.equal(b.all.length, fixture.length);
});

test("rank orders by due date, then priority, then name, undated last", () => {
	const ranked = rankTasks([
		task("undated high", { priority: "high" }),
		task("b later low", { due: "2026-10-01" }),
		task("a later low", { due: "2026-10-01" }),
		task("later high", { due: "2026-10-01", priority: "high" }),
		task("sooner", { due: "2026-09-25" }),
		task("undated low"),
	]);
	assert.deepEqual(names(ranked), [
		"sooner",
		"later high",
		"a later low",
		"b later low",
		"undated high",
		"undated low",
	]);
});
