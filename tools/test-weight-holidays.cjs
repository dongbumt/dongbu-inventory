const assert = require("node:assert/strict");
const { test } = require("node:test");
const { isWeightHoliday } = require("../supabase/functions/welstory-weight/weight-holidays.ts");

test("weekends, Korean holidays, substitutes, elections and special holidays", () => {
  for (const date of [
    "2025-01-27", "2025-06-03", "2026-05-01", "2026-06-03", "2026-07-17", "2026-09-25",
    "2027-01-01", "2027-01-02", "2027-01-03", "2027-02-09", "2027-05-03", "2027-05-13",
    "2027-07-19", "2027-09-15", "2027-12-27", "2028-04-12", "2028-10-05",
  ]) assert.equal(isWeightHoliday(date), true, date);
});

test("weekdays and invalid dates do not add a holiday recipient", () => {
  for (const date of [
    "", "2027-02-30", "2026-12-31T17:00:00Z", "2025-05-01", "2025-07-17", "2026-12-31",
    "2027-01-04", "2027-02-10", "2027-06-07", "2027-12-28", "2028-10-06",
  ]) assert.equal(isWeightHoliday(date), false, date);
});

test("2027 total matches the Korea AeroSpace Administration calendar", () => {
  // https://www.kasa.go.kr/prog/plcyBrf/brief/kor/sub01_01_04/view.do?plcyBrfNo=431
  let holidays = 0;
  for (let i = 1; i <= 365; i++) {
    if (isWeightHoliday(new Date(Date.UTC(2027, 0, i)).toISOString().slice(0, 10))) holidays++;
  }
  assert.equal(holidays, 119);
});
