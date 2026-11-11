import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
	buildFrequency,
	builderCanRepresent,
	describeFrequency,
	frequencyState,
	isRecurring,
	nextDue,
	nextDueOnOrAfter,
	parseFrequency,
	specFromFrequency,
	upcoming,
} from "../src/recurrence";

/**
 * Every rule value live in the vault, plus the edges the policy exists to get
 * right. The two marked "live" are read straight off task notes and are the
 * regression guard: if either changes, the roll-forward has drifted.
 */
const cases: Array<[rule: string, completedOn: string, expected: string, why: string]> = [
	["FREQ=WEEKLY;BYDAY=MO", "2026-08-24", "2026-08-31", "live: Take out the garbage"],
	["FREQ=WEEKLY;BYDAY=SU", "2026-08-17", "2026-08-30", "weekly snaps to the next Sunday"],
	["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", "2026-08-24", "2026-09-07", "fortnightly skips a week"],
	["FREQ=MONTHLY;BYMONTHDAY=-1", "2026-08-22", "2026-09-30", "last day of next month"],
	[
		"FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=-1",
		"2026-06-19",
		"2026-12-31",
		"live: Oil Change — six months out, not eleven days",
	],
	["FREQ=YEARLY", "2026-06-19", "2027-06-19", "bare rule keeps the completion anniversary"],
	["FREQ=MONTHLY;BYMONTHDAY=-1", "2026-01-31", "2026-02-28", "short month"],
	["FREQ=MONTHLY;BYMONTHDAY=-1", "2028-01-31", "2028-02-29", "leap February"],
	["FREQ=YEARLY", "2024-02-29", "2025-02-28", "leap day clamps to February's end"],
	["FREQ=YEARLY", "2026-03-31", "2027-03-31", "a day every year has is not clamped"],
	["FREQ=MONTHLY", "2026-01-31", "2026-02-28", "a missing day clamps, not rolls into March"],
	["FREQ=MONTHLY;INTERVAL=3", "2026-11-30", "2027-02-28", "clamping crosses a year boundary"],
	["FREQ=DAILY", "2026-08-31", "2026-09-01", "daily crosses a month boundary"],
	["FREQ=DAILY;INTERVAL=3", "2026-12-30", "2027-01-02", "interval crosses a year boundary"],
	[
		"FREQ=WEEKLY;BYDAY=MO,TH",
		"2026-08-24",
		"2026-08-27",
		"two per week takes the strict next occurrence, not next week",
	],
	[
		"FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=15",
		"2026-06-19",
		"2026-12-15",
		"anchoring at the period start keeps the 15th from being clipped",
	],
];

test("nextDue rolls each live rule forward correctly", () => {
	for (const [rule, from, expected, why] of cases) {
		assert.equal(nextDue(rule, from), expected, `${rule} from ${from} — ${why}`);
	}
});

test("nextDue never returns a date on or before the completion", () => {
	for (const [rule, from] of cases) {
		const got = nextDue(rule, from);
		assert.ok(got !== null && got > from, `${rule} from ${from} returned ${got}`);
	}
});

test("a bad or absent rule yields null rather than throwing", () => {
	for (const bad of [null, undefined, "", "   ", "not a rule", "FREQ=FORTNIGHTLY", 42]) {
		assert.equal(nextDue(bad, "2026-08-31"), null, String(bad));
		assert.equal(isRecurring(bad), false, String(bad));
		assert.equal(parseFrequency(bad), null, String(bad));
	}
});

test("an unreadable rule is its own state, never mistaken for one-time", () => {
	// The dangerous confusion: a one-time task gets done: true on completion,
	// so folding "invalid" into "none" would retire a recurring task.
	assert.equal(frequencyState("FREQ=FORTNIGHTLY"), "invalid");
	assert.equal(frequencyState("not a rule"), "invalid");
	assert.equal(frequencyState("INTERVAL=2"), "invalid");
	assert.equal(frequencyState(null), "none");
	assert.equal(frequencyState(""), "none");
	assert.equal(frequencyState("   "), "none");
	assert.equal(frequencyState("FREQ=WEEKLY;BYDAY=MO"), "valid");
});

test("COUNT above 1 is unreadable, since each completion would restart it", () => {
	assert.equal(frequencyState("FREQ=WEEKLY;BYDAY=MO;COUNT=2"), "invalid");
	assert.equal(nextDue("FREQ=WEEKLY;BYDAY=MO;COUNT=2", "2026-01-05"), null);
	// One occurrence cannot restart into a second, so it still reads.
	assert.equal(frequencyState("FREQ=WEEKLY;BYDAY=MO;COUNT=1"), "valid");
});

test("UNTIL ends a rule with no day of its own", () => {
	// This path never builds an rrule, so UNTIL is checked by hand.
	assert.equal(nextDue("FREQ=YEARLY;UNTIL=20250101", "2026-06-19"), null);
	assert.equal(nextDue("FREQ=MONTHLY;UNTIL=20260301", "2026-01-31"), "2026-02-28");
	assert.equal(nextDue("FREQ=MONTHLY;UNTIL=20260301", "2026-02-28"), null);
});

test("a month-end completion does not drift through later months", () => {
	// Rolling 31 January into 3 March used to put the task on the 3rd for good.
	let due = "2026-01-31";
	const chain: string[] = [];
	for (let i = 0; i < 3; i++) chain.push((due = nextDue("FREQ=MONTHLY", due) ?? ""));
	assert.deepEqual(chain, ["2026-02-28", "2026-03-28", "2026-04-28"]);
});

test("a bad completion date yields null", () => {
	for (const bad of ["2026-13-01", "2026-02-30", "31/08/2026", "today", ""]) {
		assert.equal(nextDue("FREQ=WEEKLY;BYDAY=MO", bad), null, bad);
	}
});

/**
 * Catching an overdue due date up to today along its own schedule, with today
 * a Tuesday, 2026-09-22. The first two are why this is not `nextDue(rule,
 * today)`: that treats today as a completion and spends the current period,
 * giving 2026-10-04 and 2026-10-31.
 */
const TODAY = "2026-09-22";
const catchUps: Array<[rule: string, due: string, expected: string, why: string]> = [
	["FREQ=WEEKLY;BYDAY=SU", "2026-09-13", "2026-09-27", "this Sunday, not next week's"],
	["FREQ=MONTHLY;BYMONTHDAY=-1", "2026-08-31", "2026-09-30", "this month's end, not next month's"],
	["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", "2026-09-14", "2026-09-28", "fortnightly keeps its phase"],
	["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", "2026-09-07", "2026-10-05", "the other fortnight keeps its own"],
	["FREQ=WEEKLY;BYDAY=MO,TH", "2026-09-10", "2026-09-24", "two a week takes the next of the two"],
	["FREQ=WEEKLY;BYDAY=TU", "2026-09-15", "2026-09-22", "an occurrence today is due today"],
	["FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=-1", "2026-06-30", "2026-12-31", "live: Oil Change"],
	["FREQ=YEARLY", "2025-06-19", "2027-06-19", "a yearly task keeps its anniversary"],
	["FREQ=DAILY", "2026-09-01", "2026-09-22", "daily lands on today"],
	["FREQ=WEEKLY;BYDAY=MO", "2026-09-09", "2026-09-28", "a due date off the rule lands back on it"],
];

test("nextDueOnOrAfter catches an overdue date up along its own schedule", () => {
	for (const [rule, due, expected, why] of catchUps) {
		assert.equal(nextDueOnOrAfter(rule, due, TODAY), expected, `${rule} due ${due} — ${why}`);
	}
});

test("nextDueOnOrAfter never lands before today", () => {
	// The rules in `cases` too, each taking its completion date as the due date.
	for (const [rule, due] of [...catchUps, ...cases]) {
		const got = nextDueOnOrAfter(rule, due, TODAY);
		assert.ok(got !== null && got >= TODAY, `${rule} due ${due} returned ${got}`);
	}
});

test("a due date already on or after today is left where it is", () => {
	assert.equal(nextDueOnOrAfter("FREQ=WEEKLY;BYDAY=TU", TODAY, TODAY), TODAY);
	assert.equal(nextDueOnOrAfter("FREQ=WEEKLY;BYDAY=MO", "2026-09-30", TODAY), "2026-09-30");
});

test("a schedule that ends before today yields null", () => {
	assert.equal(nextDueOnOrAfter("FREQ=WEEKLY;BYDAY=MO;COUNT=1", "2026-09-14", TODAY), null);
	assert.equal(nextDueOnOrAfter("FREQ=WEEKLY;BYDAY=MO;UNTIL=20260915", "2026-09-14", TODAY), null);
	assert.equal(nextDueOnOrAfter("FREQ=YEARLY;UNTIL=20250101", "2024-06-19", TODAY), null);
});

test("nextDueOnOrAfter yields null for a bad rule or a bad date", () => {
	for (const bad of [null, "", "not a rule", "FREQ=FORTNIGHTLY"]) {
		assert.equal(nextDueOnOrAfter(bad, "2026-09-14", TODAY), null, String(bad));
	}
	for (const bad of ["2026-02-30", "14/09/2026", "today", ""]) {
		assert.equal(nextDueOnOrAfter("FREQ=WEEKLY;BYDAY=MO", bad, TODAY), null, `due ${bad}`);
		assert.equal(nextDueOnOrAfter("FREQ=WEEKLY;BYDAY=MO", "2026-09-14", bad), null, `today ${bad}`);
	}
});

test("build and parse round-trip, and stay terse", () => {
	assert.equal(
		buildFrequency({ freq: "YEARLY", interval: 1, byday: [], lastDayOfMonth: false }),
		"FREQ=YEARLY",
		"INTERVAL=1 is never emitted",
	);
	for (const rule of [
		"FREQ=WEEKLY;BYDAY=MO",
		"FREQ=WEEKLY;INTERVAL=2;BYDAY=MO",
		"FREQ=MONTHLY;BYMONTHDAY=-1",
		"FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=-1",
		"FREQ=YEARLY",
		"FREQ=DAILY;INTERVAL=3",
	]) {
		const spec = specFromFrequency(rule);
		assert.ok(spec, `no spec for ${rule}`);
		assert.equal(buildFrequency(spec), rule, `round-trip failed for ${rule}`);
	}
});

test("the builder knows which rules it can show whole", () => {
	for (const rule of [
		"FREQ=WEEKLY;BYDAY=MO",
		"FREQ=WEEKLY;INTERVAL=2;BYDAY=MO",
		"FREQ=WEEKLY;BYDAY=TH,MO",
		"FREQ=MONTHLY;BYMONTHDAY=-1",
		"FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=-1",
		"FREQ=YEARLY",
		"FREQ=YEARLY;INTERVAL=1",
		"FREQ=DAILY;INTERVAL=3",
	]) {
		assert.equal(builderCanRepresent(rule), true, rule);
	}
	// Each of these would come back from the builder as a different schedule.
	for (const rule of [
		"FREQ=MONTHLY;BYDAY=1MO",
		"FREQ=MONTHLY;BYMONTHDAY=15",
		"FREQ=YEARLY;BYMONTH=3",
		"FREQ=WEEKLY;BYDAY=MO;UNTIL=20270101",
		"FREQ=WEEKLY;BYDAY=MO;COUNT=1",
	]) {
		assert.equal(builderCanRepresent(rule), false, rule);
	}
	assert.equal(builderCanRepresent("not a rule"), false);
});

test("every live rule renders in plain English", () => {
	for (const [rule] of cases) {
		assert.ok(describeFrequency(rule).length > 0, rule);
	}
	assert.equal(describeFrequency(""), "");
});

test("upcoming returns ascending future dates", () => {
	const dates = upcoming("FREQ=WEEKLY;BYDAY=MO", "2026-08-31", 3);
	assert.deepEqual(dates, ["2026-08-31", "2026-09-07", "2026-09-14"]);
	assert.deepEqual(upcoming("nonsense", "2026-08-31"), []);
});

test("a month-end rule reads as a sentence", () => {
	// rrule's own toText stops at "on the last", which is not English. Only the
	// bare trailing form is patched — an ordinal weekday must survive intact.
	assert.equal(describeFrequency("FREQ=MONTHLY;BYMONTHDAY=-1"), "every month on the last day");
	assert.equal(
		describeFrequency("FREQ=MONTHLY;INTERVAL=6;BYMONTHDAY=-1"),
		"every 6 months on the last day",
	);
	assert.match(describeFrequency("FREQ=MONTHLY;BYDAY=-1MO"), /last Monday$/);
	assert.equal(describeFrequency("FREQ=WEEKLY;BYDAY=TU"), "every week on Tuesday");
});
