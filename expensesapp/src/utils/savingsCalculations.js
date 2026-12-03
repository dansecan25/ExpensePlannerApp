import {
  getRecurringDeductionOccurrenceDates,
  parseExcludedDates,
} from "./recurringDeductionSchedule";

export const getSavingsAvailableAsOfDate = (movements, asOfDate) =>
  movements.reduce((total, movement) => {
    if (movement.date.slice(0, 10) > asOfDate) {
      return total;
    }
    const amount = Number(movement.value || 0);
    const used = Number(movement.savings_used || 0);
    if (
      !movement.recurrence_frequency ||
      (Number(movement.recurrence_active ?? 1) !== 1 &&
        !movement.recurrence_stopped_date)
    ) {
      return total + amount - used;
    }

    const dueDates = getRecurringDeductionOccurrenceDates(
      movement,
      movement.date.slice(0, 10),
      asOfDate,
    );
    const firstCounts = parseExcludedDates(movement.excluded_dates).has(
      movement.date.slice(0, 10),
    )
      ? 0
      : 1;
    return total + amount * (firstCounts + dueDates.length) - used;
  }, 0);

const FAR_FUTURE_DATE = "9999-12-31";
const OPEN_ENDED_PLAN_YEARS = 2;

const isOpenEnded = movement =>
  Boolean(movement.recurrence_frequency) &&
  Number(movement.recurrence_active ?? 1) === 1 &&
  !movement.recurrence_end_date &&
  !movement.recurrence_stopped_date;

const getLastContributionDate = movement => {
  const firstDate = movement.date.slice(0, 10);
  const firstDates = parseExcludedDates(movement.excluded_dates).has(firstDate)
    ? []
    : [firstDate];
  // The schedule stops itself at the end or stop date.
  const dates = movement.recurrence_frequency
    ? getRecurringDeductionOccurrenceDates(movement, firstDate, FAR_FUTURE_DATE)
    : [];
  return [...firstDates, ...dates].pop() ?? null;
};

// What a group will hold once every planned contribution has been made, less
// everything used or recorded as spent from it. Open-ended recurring savings
// have no last date, so they count up to the app's two-year projection window.
export const getSavingsGroupPlan = (movements, spending, today) => {
  if (!movements.length) {
    return null;
  }
  const finiteDates = movements
    .filter(movement => !isOpenEnded(movement))
    .map(getLastContributionDate)
    .filter(Boolean);
  const openEnded = movements.some(isOpenEnded);
  const horizon = `${Number(today.slice(0, 4)) + OPEN_ENDED_PLAN_YEARS}${today.slice(4, 10)}`;
  const candidates = [
    ...finiteDates,
    ...(openEnded ? [horizon, ...movements.filter(isOpenEnded).map(movement => movement.date.slice(0, 10))] : []),
  ];
  if (!candidates.length) {
    return null;
  }
  const lastDate = candidates.reduce((latest, date) =>
    date > latest ? date : latest,
  );
  const spent = spending.reduce(
    (total, movement) => total + Number(movement.value || 0),
    0,
  );
  return {
    total: getSavingsAvailableAsOfDate(movements, lastDate) - spent,
    lastDate,
    isOpenEnded: openEnded,
  };
};

const movementTagIds = movement =>
  String(movement.tag_ids || "")
    .split(",")
    .filter(Boolean)
    .map(Number);

const inSavingsGroup = (movement, tagId) =>
  tagId === null || tagId === undefined
    ? movementTagIds(movement).length === 0
    : movementTagIds(movement).includes(Number(tagId));

export const isSavingsContribution = movement =>
  movement.kind === "savings" ||
  (movement.kind === "expense" && Number(movement.is_savings) === 1);

export const isSavingsSpending = movement =>
  movement.kind === "savings_use" ||
  (movement.kind === "expense" && Number(movement.is_savings_withdrawal) === 1);

// Savings a group holds in one account on a date: its contributions so far,
// less every use recorded against the group from that account. tagId null
// means savings with no group.
export const getGroupSavingsAvailable = (
  expenses,
  { tagId = null, accountId, asOfDate },
) => {
  const inScope = movement =>
    inSavingsGroup(movement, tagId) &&
    Number(movement.account_id) === Number(accountId);
  const contributions = expenses.filter(
    movement => isSavingsContribution(movement) && inScope(movement),
  );
  const used = expenses
    .filter(
      movement =>
        isSavingsSpending(movement) &&
        inScope(movement) &&
        movement.date.slice(0, 10) <= asOfDate,
    )
    .reduce((total, movement) => total + Number(movement.value || 0), 0);
  return getSavingsAvailableAsOfDate(contributions, asOfDate) - used;
};
