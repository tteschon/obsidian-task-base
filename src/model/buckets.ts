import { type ISODate, addDays, parseISO, toISO } from "../dates";
import { frequencyState, isRecurring } from "../recurrence";
import type { Task } from "./task";

/**
 * Sorting tasks into the pane's sections.
 *
 * Pure — no `obsidian` import, only types from `./task` — so the promise the
 * pane makes, that its sections partition the open set, is tested rather than
 * left to be noticed when a task goes missing. `TaskRepository` finds the
 * tasks; this decides where each one goes.
 */

export interface Buckets {
	overdue: Task[];
	today: Task[];
	thisWeek: Task[];
	needsAttention: Task[];
	/** Every other open task — see `bucketTasks`. */
	later: Task[];
	/** Recurring tasks left at `done: true` — they have stopped recurring. */
	stalled: Task[];
	/** Tasks whose `frequency` is set but unreadable. */
	invalidRule: Task[];
	all: Task[];
}

const PRIORITY_WEIGHT: Record<string, number> = { high: 0, medium: 1, low: 2 };

/** Tasks ordered by due date, then priority, then name. */
export function rankTasks(tasks: Task[]): Task[] {
	return [...tasks].sort((a, b) => {
		if (a.due && b.due && a.due !== b.due) return a.due < b.due ? -1 : 1;
		if (a.due && !b.due) return -1;
		if (!a.due && b.due) return 1;
		const p = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority];
		if (p !== 0) return p;
		return a.name.localeCompare(b.name);
	});
}

export function bucketTasks(all: Task[], today: ISODate): Buckets {
	const open = all.filter((t) => !t.done);
	const todayDate = parseISO(today);
	const weekOut = todayDate ? toISO(addDays(todayDate, 7)) : today;

	const overdue = open.filter((t) => t.due !== null && t.due < today);
	const dueToday = open.filter((t) => t.due === today);
	const thisWeek = open.filter((t) => t.due !== null && t.due > today && t.due <= weekOut);
	// Recurring tasks with no due date are waiting on a first completion.
	// They are a queue, not overdue work — the sidebar says so.
	const needsAttention = open.filter((t) => t.due === null && isRecurring(t.frequency));

	// Everything else that is open, defined as the remainder rather than as
	// "due beyond the week". A date window would leave the same hole one
	// step further out: a one-time task with no due date at all matches
	// none of the filters above, since needsAttention requires a rule. As a
	// remainder these sections partition the open set, so no open task can
	// be missing from the pane while the footer counts it.
	const placed = new Set([...overdue, ...dueToday, ...thisWeek, ...needsAttention]);
	const later = open.filter((t) => !placed.has(t));
	// A recurring task sitting at done: true has silently stopped
	// recurring. Nothing else in the vault reports this.
	const stalled = all.filter((t) => t.done && isRecurring(t.frequency));
	// A frequency that will not parse is neither recurring nor one-time.
	// Completing it either way would be a guess, so it is reported instead.
	const invalidRule = all.filter((t) => frequencyState(t.frequency) === "invalid");

	return {
		overdue: rankTasks(overdue),
		today: rankTasks(dueToday),
		thisWeek: rankTasks(thisWeek),
		needsAttention: rankTasks(needsAttention),
		later: rankTasks(later),
		stalled: rankTasks(stalled),
		invalidRule: rankTasks(invalidRule),
		all,
	};
}
