jest.mock("../src/utils/database_connector", () => ({
  getLocalDate: (date = new Date()) => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  },
}));

const {
  getBalanceBeforeDate,
  getAccountBalancesOnDate,
  getBalanceOnDate,
  getCashflowProjection,
  getDeductionAffordabilityRiskWithinSixMonths,
  getPreLastAvailableDay,
  getSalaryDeductions,
  subscriptionWouldGoNegativeWithinSixMonths,
  wouldGoNegativeWithinSixMonths,
} = require("../src/utils/financeCalculations");
const {
  getSubscriptionOccurrenceDates,
} = require("../src/utils/subscriptionSchedule");
const {
  getRecurringDeductionOccurrenceDates,
} = require("../src/utils/recurringDeductionSchedule");
const {
  getSavingsAvailableAsOfDate,
} = require("../src/utils/savingsCalculations");
const { formatDisplayDate } = require("../src/utils/dateFormatting");

describe("display date formatting", () => {
  test("formats date values as DD MON YYYY without timezone shifts", () => {
    expect(formatDisplayDate("2026-10-07")).toBe("07 Oct 2026");
    expect(formatDisplayDate("2026-01-02T00:00:00.000Z")).toBe("02 Jan 2026");
  });

  test("leaves invalid date values unchanged", () => {
    expect(formatDisplayDate("not-a-date")).toBe("not-a-date");
  });
});

const emptyData = overrides => ({
  salary: null,
  expenses: [],
  accounts: [{ id: 1, name: "Main account", opening_balance: 100 }],
  subscriptions: [],
  salaryDeductions: [],
  otherTaxes: [],
  ...overrides,
});

describe("cash-flow calculations", () => {
  test("assigns transactions without an account to Main account", () => {
    const projection = getCashflowProjection(
      emptyData({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 100 },
          { id: 2, name: "BAC", opening_balance: 50 },
        ],
        expenses: [
          {
            id: 1,
            date: "2026-01-03",
            name: "Unassigned deduction",
            value: 10,
            kind: "expense",
            account_id: null,
          },
          {
            id: 2,
            date: "2026-01-04",
            name: "BAC income",
            value: 5,
            kind: "income",
            account_id: 2,
          },
          {
            id: 3,
            date: "2026-01-05",
            name: "Unassigned income",
            value: 7,
            kind: "income",
            account_id: null,
          },
        ],
      }),
      new Date(2026, 0, 1, 12),
      5,
    );

    expect(projection.accountBalances).toEqual([
      { id: 1, name: "Main account", opening_balance: 100, balance: 100 },
      { id: 2, name: "BAC", opening_balance: 50, balance: 50 },
    ]);
    expect(projection.unassignedBalance).toBe(0);
    expect(projection.events.map(event => event.account_id)).toEqual([1, 2, 1]);
    expect(
      getAccountBalancesOnDate(
        projection,
        "2026-01-05",
        new Date(2026, 0, 1, 12),
      ).accounts,
    ).toEqual([
      { id: 1, name: "Main account", opening_balance: 100, balance: 97 },
      { id: 2, name: "BAC", opening_balance: 50, balance: 55 },
    ]);
  });

  test("calculates account balances before and after dated movements", () => {
    const projection = {
      todayBalance: 160,
      accountBalances: [
        { id: 1, name: "Checking", balance: 100 },
        { id: 2, name: "Savings", balance: 60 },
      ],
      events: [
        {
          date: "2026-01-08",
          kind: "income",
          amount: 10,
          account_id: 2,
        },
        {
          date: "2026-01-12",
          kind: "expense",
          amount: 20,
          account_id: 1,
        },
      ],
    };

    expect(
      getAccountBalancesOnDate(
        projection,
        "2026-01-12",
        new Date(2026, 0, 10, 12),
      ),
    ).toEqual({
      accounts: [
        { id: 1, name: "Checking", balance: 80 },
        { id: 2, name: "Savings", balance: 60 },
      ],
      unassignedBalance: 0,
      total: 140,
    });
    expect(
      getAccountBalancesOnDate(
        projection,
        "2026-01-08",
        new Date(2026, 0, 10, 12),
      ),
    ).toEqual({
      accounts: [
        { id: 1, name: "Checking", balance: 100 },
        { id: 2, name: "Savings", balance: 50 },
      ],
      unassignedBalance: 0,
      total: 150,
    });
  });

  test("moves money between accounts without changing the combined balance", () => {
    const asOf = new Date(2026, 0, 1, 12);
    const projection = getCashflowProjection(
      emptyData({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 100 },
          { id: 2, name: "BAC", opening_balance: 25 },
        ],
        accountTransfers: [
          {
            date: "2026-01-03",
            from_account_id: 1,
            to_account_id: 2,
            amount: 30,
            from_account_name: "Main account",
            to_account_name: "BAC",
          },
        ],
      }),
      asOf,
      5,
    );

    expect(projection.todayBalance).toBe(125);
    expect(
      getAccountBalancesOnDate(projection, "2026-01-03", asOf).accounts.map(
        account => account.balance,
      ),
    ).toEqual([70, 55]);
    expect(
      getAccountBalancesOnDate(projection, "2026-01-03", asOf).total,
    ).toBe(125);
  });

  test("projects recurring deductions at inflated amounts and keeps transfers total-neutral", () => {
    const asOf = new Date(2026, 9, 7, 12);
    const deductions = [
      ["Pago aparta", 110000],
      ["buses", 14800],
      ["Pago Lenovo", 27000],
      ["Pago 12 meses Cell", 35350, 35500],
      ["Pago mac", 56000],
    ];
    const projection = getCashflowProjection(
      emptyData({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 1000000 },
          { id: 2, name: "BAC", opening_balance: 500000 },
        ],
        expenses: deductions.map(([name, value, inflatedValue]) => ({
          date: "2026-10-31",
          name,
          value,
          inflated_value: inflatedValue ?? null,
          kind: "expense",
          account_id: 1,
          recurrence_frequency: "monthly",
        })),
        accountTransfers: [
          {
            id: 11,
            date: "2026-10-31",
            from_account_id: 2,
            to_account_id: 1,
            amount: 129500,
            recurrence_frequency: "monthly",
            recurrence_active: 1,
          },
        ],
      }),
      asOf,
      24,
    );
    const availableBeforeMovements = getBalanceOnDate(
      projection,
      "2026-10-30",
      asOf,
    );
    const availableAfterMovements = getBalanceOnDate(
      projection,
      "2026-10-31",
      asOf,
    );
    const cellPayment = projection.events.find(
      event => event.name === "Pago 12 meses Cell" && event.date === "2026-10-31",
    );
    const accountBalances = getAccountBalancesOnDate(
      projection,
      "2026-10-31",
      asOf,
    );

    expect(cellPayment).toMatchObject({
      amount: 35350,
      inflated_value: 35500,
    });
    expect(availableBeforeMovements - availableAfterMovements).toBe(243300);
    expect(accountBalances.total).toBe(availableAfterMovements);
    expect(
      accountBalances.accounts.reduce(
        (sum, account) => sum + account.balance,
        0,
      ) + accountBalances.unassignedBalance,
    ).toBe(availableAfterMovements);
  });

  test("projects recurring account transfers only on their scheduled dates", () => {
    const projection = getCashflowProjection(
      emptyData({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 100 },
          { id: 2, name: "BAC", opening_balance: 0 },
        ],
        accountTransfers: [
          {
            id: 9,
            date: "2026-01-03",
            from_account_id: 1,
            to_account_id: 2,
            amount: 10,
            from_account_name: "Main account",
            to_account_name: "BAC",
            recurrence_frequency: "weekly",
            recurrence_active: 1,
          },
        ],
      }),
      new Date(2026, 0, 1, 12),
      16,
    );

    expect(
      projection.events
        .filter(event => event.kind === "transfer_out")
        .map(event => event.date),
    ).toEqual(["2026-01-03", "2026-01-10", "2026-01-17"]);
    expect(projection.endingBalance).toBe(100);
    expect(
      getAccountBalancesOnDate(
        projection,
        "2026-01-10",
        new Date(2026, 0, 1, 12),
      ).accounts.map(account => account.balance),
    ).toEqual([80, 20]);
  });

  test("warns about a negative account even when the combined balance stays positive", () => {
    const today = new Date();
    const todayString = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-");
    const risk = getDeductionAffordabilityRiskWithinSixMonths(
      emptyData({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 100 },
          { id: 2, name: "BAC", opening_balance: 1000 },
        ],
      }),
      {
        date: todayString,
        name: "Account deduction",
        amount: 150,
        account_id: 1,
        kind: "expense",
      },
    );

    expect(risk.wouldGoNegative).toBe(true);
    expect(risk.negativeDate).toBeNull();
    expect(risk.negativeAccount).toMatchObject({
      date: todayString,
      accountId: 1,
      accountName: "Main account",
      balance: -50,
    });
    expect(risk.projection.todayBalance).toBe(950);
  });

  test("stopped recurring transfers retain dates through the stop date only", () => {
    const projection = getCashflowProjection(
      emptyData({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 100 },
          { id: 2, name: "BAC", opening_balance: 0 },
        ],
        accountTransfers: [
          {
            id: 10,
            date: "2026-01-03",
            from_account_id: 1,
            to_account_id: 2,
            amount: 10,
            from_account_name: "Main account",
            to_account_name: "BAC",
            recurrence_frequency: "weekly",
            recurrence_active: 0,
            recurrence_stopped_date: "2026-01-10",
          },
        ],
      }),
      new Date(2026, 0, 1, 12),
      20,
    );

    expect(
      projection.events
        .filter(event => event.kind === "transfer_out")
        .map(event => event.date),
    ).toEqual(["2026-01-03", "2026-01-10"]);
    expect(projection.endingBalance).toBe(100);
  });

  test("routes salary to the configured account and deducts savings once", () => {
    const projection = getCashflowProjection(
      emptyData({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 100 },
          { id: 2, name: "BAC", opening_balance: 50 },
        ],
        salary: {
          amount: 1000,
          balance: 0,
          last_deposit: "2026-01-01",
          fixed: 1,
          deposits_date: "Fixed date",
          fixed_day: 15,
          account_id: 2,
        },
        expenses: [
          {
            id: 1,
            date: "2026-01-03",
            name: "Bus savings",
            value: 20,
            kind: "savings",
            is_savings: 1,
            account_id: 1,
          },
          {
            id: 2,
            date: "2026-01-04",
            name: "Bus fare from savings",
            value: 5,
            kind: "savings_use",
            is_savings_withdrawal: 1,
            account_id: 1,
          },
        ],
      }),
      new Date(2026, 0, 1, 12),
      20,
    );

    expect(projection.events.find(event => event.source === "salary").account_id).toBe(2);
    expect(
      getAccountBalancesOnDate(
        projection,
        "2026-01-15",
        new Date(2026, 0, 1, 12),
      ).accounts.map(account => account.balance),
    ).toEqual([80, 1050]);
  });

  test("carries dated transactions forward and flags the first negative date", () => {
    const projection = getCashflowProjection(
      emptyData({
        expenses: [
          {
            id: 1,
            date: "2026-01-03",
            name: "Planned purchase",
            value: 120,
            kind: "expense",
            account_id: 1,
          },
          {
            id: 2,
            date: "2026-01-04",
            name: "Payment",
            value: 30,
            kind: "income",
            account_id: 1,
          },
        ],
      }),
      new Date(2026, 0, 1, 12),
      5,
    );

    expect(projection.todayBalance).toBe(100);
    expect(projection.negativeDates[0]).toBe("2026-01-03");
    expect(projection.balances.find(row => row.date === "2026-01-04").balance).toBe(10);
    expect(projection.accountBalances[0].balance).toBe(100);
  });

  test("includes recorded income dated before the salary profile date", () => {
    const projection = getCashflowProjection(
      emptyData({
        salary: {
          amount: 1000,
          balance: 0,
          last_deposit: "2026-10-06",
          fixed: 1,
          deposits_date: "Pre last day of month",
          fixed_day: null,
        },
        expenses: [
          {
            id: 1,
            date: "2026-09-30",
            name: "Recorded income",
            value: 20800,
            kind: "income",
            account_id: null,
          },
        ],
      }),
      new Date(2026, 9, 2, 12),
    );

    expect(projection.todayBalance).toBe(20800);
  });

  test("deducts subscription occurrences already due earlier this month", () => {
    const data = emptyData({
      accounts: [{ id: 1, name: "Main account", opening_balance: 20800 }],
      subscriptions: [
        {
          id: 1,
          name: "Crunchyroll",
          amount: 3000,
          start_date: "2026-10-02",
          frequency: "monthly",
          interval_days: null,
          active: 1,
          account_id: 1,
        },
      ],
    });
    const projection = getCashflowProjection(data, new Date(2026, 9, 7, 12), 60);

    expect(projection.todayBalance).toBe(17800);
    expect(projection.accountBalances[0].balance).toBe(17800);
    expect(
      projection.events.filter(event => event.subscription).map(event => event.date),
    ).toEqual(["2026-10-02", "2026-11-02", "2026-12-02"]);
  });

  test("includes a past-due occurrence when checking a new subscription", () => {
    const today = new Date();
    const asOf = new Date(today.getFullYear(), today.getMonth(), 7, 12);
    const year = asOf.getFullYear();
    const month = String(asOf.getMonth() + 1).padStart(2, "0");
    const subscription = {
      name: "Subscription due earlier this month",
      amount: 3000,
      start_date: `${year}-${month}-02`,
      frequency: "monthly",
      interval_days: null,
      active: true,
      account_id: 1,
    };

    expect(
      subscriptionWouldGoNegativeWithinSixMonths(
        emptyData({
          accounts: [{ id: 1, name: "Main account", opening_balance: 2500 }],
        }),
        subscription,
      ),
    ).toBe(true);
  });

  test("includes recorded income in the balance before the next salary payment", () => {
    const asOf = new Date(2026, 9, 2, 12);
    const projection = getCashflowProjection(
      emptyData({
        accounts: [{ id: 1, name: "Main account", opening_balance: 0 }],
        salary: {
          amount: 1000,
          balance: 0,
          last_deposit: "2026-10-06",
          fixed: 1,
          deposits_date: "Pre last day of month",
          fixed_day: null,
        },
        expenses: [
          {
            id: 1,
            date: "2026-09-30",
            name: "Recorded income",
            value: 20800,
            kind: "income",
            account_id: null,
          },
        ],
      }),
      asOf,
    );

    expect(getBalanceBeforeDate(projection, "2026-10-29", asOf)).toBe(20800);
  });

  test("blocks a deduction that makes the six-month balance negative", () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const candidateDate = [
      tomorrow.getFullYear(),
      String(tomorrow.getMonth() + 1).padStart(2, "0"),
      String(tomorrow.getDate()).padStart(2, "0"),
    ].join("-");
    const data = emptyData();
    expect(
      wouldGoNegativeWithinSixMonths(data, {
        date: candidateDate,
        name: "Large purchase",
        amount: 101,
        kind: "expense",
        account_id: 1,
      }),
    ).toBe(true);
  });

  test("keeps 8,800 CRC monthly subscriptions affordable on a 1,320,000 CRC salary", () => {
    const today = new Date();
    const todayString = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-");
    const data = emptyData({
      salary: {
        amount: 1320000,
        balance: 0,
        last_deposit: todayString,
        fixed: 1,
        deposits_date: "Pre last day of month",
        fixed_day: null,
      },
      subscriptions: [
        {
          id: 1,
          name: "Crunchyroll",
          amount: 3000,
          start_date: todayString,
          frequency: "monthly",
          interval_days: null,
          active: 1,
          account_id: 1,
        },
      ],
    });

    expect(
      subscriptionWouldGoNegativeWithinSixMonths(data, {
        name: "Google One",
        amount: 5800,
        start_date: todayString,
        frequency: "monthly",
        interval_days: null,
        active: true,
        account_id: 1,
      }),
    ).toBe(false);
  });

  test("applies progressive Hacienda brackets and configured CCSS", () => {
    const deductions = getSalaryDeductions(
      1500000,
      [
        { min_salary: 918000, max_salary: 1347000, percentage: 10 },
        { min_salary: 1347000, max_salary: 2364000, percentage: 15 },
      ],
      [{ name: "CCSS", percentage: 10 }],
    );
    expect(deductions).toBe(215850);
  });

  test("reduces projected net salary by the monthly Savings mode amount", () => {
    const today = new Date();
    const todayString = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-");
    const projection = getCashflowProjection(
      emptyData({
        salary: {
          amount: 100000,
          balance: 0,
          last_deposit: todayString,
          fixed: 1,
          deposits_date: "Last day of month",
          fixed_day: null,
          savings_mode_enabled: 1,
          savings_mode_amount: 10000,
        },
      }),
      today,
    );
    const nextSalaryDeposit = projection.events.find(
      event => event.source === "salary",
    );

    expect(nextSalaryDeposit.amount).toBe(90000);
  });

  test("applies future salary changes from their effective date", () => {
    const projection = getCashflowProjection(
      emptyData({
        salary: {
          amount: 100000,
          balance: 0,
          last_deposit: "2026-10-01",
          fixed: 1,
          deposits_date: "Last day of month",
          fixed_day: null,
        },
        salaryChanges: [
          {
            effective_date: "2026-11-01",
            amount: 200000,
            income_type: "fixed",
            deposits_date: "Last day of month",
            fixed_day: null,
          },
        ],
      }),
      new Date(2026, 9, 2, 12),
      90,
    );

    expect(
      projection.events.find(event => event.date === "2026-10-31").amount,
    ).toBe(100000);
    expect(
      projection.events.find(event => event.date === "2026-11-30").amount,
    ).toBe(200000);
  });

  test("stops projected deposits when a future salary schedule becomes unemployed", () => {
    const projection = getCashflowProjection(
      emptyData({
        salary: {
          amount: 100000,
          balance: 0,
          last_deposit: "2026-10-01",
          fixed: 1,
          deposits_date: "Last day of month",
          fixed_day: null,
        },
        salaryChanges: [
          {
            effective_date: "2026-11-01",
            amount: null,
            income_type: "unemployed",
            deposits_date: null,
            fixed_day: null,
          },
        ],
      }),
      new Date(2026, 9, 2, 12),
      90,
    );

    expect(projection.events.some(event => event.date === "2026-10-31")).toBe(true);
    expect(projection.events.some(event => event.date === "2026-11-30")).toBe(false);
  });
});

describe("subscription schedules", () => {
  test("uses the requested pre-last deposit weekday rule", () => {
    const asDate = value =>
      `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(
        value.getDate(),
      ).padStart(2, "0")}`;

    expect(asDate(getPreLastAvailableDay(2026, 9))).toBe("2026-10-29");
    expect(asDate(getPreLastAvailableDay(2026, 10))).toBe("2026-11-27");
    expect(asDate(getPreLastAvailableDay(2026, 4))).toBe("2026-05-28");
    expect(asDate(getPreLastAvailableDay(2026, 6))).toBe("2026-07-30");
    expect(asDate(getPreLastAvailableDay(2026, 11))).toBe("2026-12-30");
    expect(asDate(getPreLastAvailableDay(2026, 1))).toBe("2026-02-26");
  });

  describe("recurring deduction schedules", () => {
    test("clamps monthly dates to month end and restores the original day", () => {
      expect(
        getRecurringDeductionOccurrenceDates(
          {
            date: "2026-01-30",
            recurrence_frequency: "monthly",
          },
          "2026-01-01",
          "2026-03-31",
        ),
      ).toEqual(["2026-02-28", "2026-03-30"]);
    });

    describe("savings availability", () => {
      test("counts recurring savings only on or after each scheduled date", () => {
        const movement = {
          id: 7,
          date: "2026-10-02",
          value: 3000,
          recurrence_frequency: "monthly",
          recurrence_active: 1,
        };

        expect(getSavingsAvailableAsOfDate([movement], "2026-10-01")).toBe(0);
        expect(getSavingsAvailableAsOfDate([movement], "2026-10-02")).toBe(3000);
        expect(getSavingsAvailableAsOfDate([movement], "2026-11-01")).toBe(3000);
        expect(getSavingsAvailableAsOfDate([movement], "2026-11-02")).toBe(6000);
        expect(
          getSavingsAvailableAsOfDate(
            [{ ...movement, savings_used: 1000 }],
            "2026-11-02",
          ),
        ).toBe(5000);
      });

      test("respects inclusive end and stop dates for recurring savings", () => {
        expect(
          getSavingsAvailableAsOfDate(
            [
              {
                date: "2026-10-02",
                value: 3000,
                recurrence_frequency: "monthly",
                recurrence_end_date: "2026-11-02",
              },
            ],
            "2026-12-02",
          ),
        ).toBe(6000);
        expect(
          getSavingsAvailableAsOfDate(
            [
              {
                date: "2026-10-02",
                value: 3000,
                recurrence_frequency: "monthly",
                recurrence_active: 0,
                recurrence_stopped_date: "2026-11-01",
              },
            ],
            "2026-12-02",
          ),
        ).toBe(3000);
      });
    });

    test("stops generating occurrences after the inclusive end date", () => {
      expect(
        getRecurringDeductionOccurrenceDates(
          {
            date: "2026-10-02",
            recurrence_frequency: "monthly",
            recurrence_end_date: "2026-12-02",
          },
          "2026-10-01",
          "2027-03-01",
        ),
      ).toEqual(["2026-11-02", "2026-12-02"]);
    });

    test("generates weekly and yearly occurrences from the selected date", () => {
      expect(
        getRecurringDeductionOccurrenceDates(
          { date: "2026-10-02", recurrence_frequency: "weekly" },
          "2026-10-01",
          "2026-10-23",
        ),
      ).toEqual(["2026-10-09", "2026-10-16", "2026-10-23"]);
      expect(
        getRecurringDeductionOccurrenceDates(
          { date: "2024-02-29", recurrence_frequency: "yearly" },
          "2024-01-01",
          "2027-12-31",
        ),
      ).toEqual(["2025-02-28", "2026-02-28", "2027-02-28"]);
    });

    test("includes future occurrences in cash-flow projection without duplicating the first deduction", () => {
      const data = emptyData({
        accounts: [{ id: 1, name: "Main account", opening_balance: 20800 }],
        expenses: [
          {
            id: 10,
            date: "2026-10-02",
            name: "Rent",
            value: 3000,
            kind: "expense",
            account_id: 1,
            recurrence_frequency: "monthly",
          },
        ],
      });
      const projection = getCashflowProjection(
        data,
        new Date(2026, 9, 7, 12),
        60,
      );

      expect(projection.todayBalance).toBe(17800);
      expect(
        projection.events
          .filter(event => event.recurring_deduction)
          .map(event => event.date),
      ).toEqual(["2026-11-02", "2026-12-02"]);
    });

    test("checks every recurring occurrence in the six-month deduction guard", () => {
      const today = new Date();
      const todayString = [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, "0"),
        String(today.getDate()).padStart(2, "0"),
      ].join("-");

      expect(
        wouldGoNegativeWithinSixMonths(
          emptyData({
            accounts: [{ id: 1, name: "Main account", opening_balance: 6000 }],
          }),
          {
            date: todayString,
            name: "Rent",
            amount: 3000,
            account_id: 1,
            kind: "expense",
            recurrence_frequency: "monthly",
          },
        ),
      ).toBe(true);
    });

    test("does not project recurring deductions after they have been halted", () => {
      const projection = getCashflowProjection(
        emptyData({
          accounts: [{ id: 1, name: "Main account", opening_balance: 20800 }],
          expenses: [
            {
              id: 10,
              date: "2026-10-02",
              name: "Rent",
              value: 3000,
              kind: "expense",
              account_id: 1,
              recurrence_frequency: "monthly",
              recurrence_active: 0,
            },
          ],
        }),
        new Date(2026, 9, 7, 12),
        60,
      );

      expect(projection.todayBalance).toBe(17800);
      expect(projection.events.some(event => event.recurring_deduction)).toBe(false);
    });
  });

  test("includes earlier subscription occurrences within the selected month", () => {
    expect(
      getSubscriptionOccurrenceDates(
        {
          start_date: "2026-10-02",
          frequency: "monthly",
        },
        "2026-10-01",
        "2026-10-31",
      ),
    ).toEqual(["2026-10-02"]);
  });

  test("keeps a monthly end-of-month schedule on each month's last day", () => {
    expect(
      getSubscriptionOccurrenceDates(
        {
          start_date: "2026-01-31",
          frequency: "monthly",
        },
        "2026-01-01",
        "2026-04-30",
      ),
    ).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
  });
});

describe("balances stay correct as months pass", () => {
  const asOf = new Date(2027, 2, 15, 12);
  const base = overrides =>
    emptyData({
      accounts: [{ id: 1, name: "Main account", opening_balance: 1000 }],
      ...overrides,
    });

  test("keeps recurring occurrences from earlier months in today's balance", () => {
    const projection = getCashflowProjection(
      base({
        expenses: [
          {
            id: 1,
            date: "2026-11-10",
            name: "Rent",
            value: 100,
            kind: "expense",
            account_id: 1,
            recurrence_frequency: "monthly",
            recurrence_active: 1,
          },
        ],
      }),
      asOf,
      1,
    );
    // Nov, Dec, Jan, Feb and Mar 10th.
    expect(projection.todayBalance).toBe(500);
  });

  test("keeps earlier subscription charges and recurring transfers", () => {
    const projection = getCashflowProjection(
      base({
        accounts: [
          { id: 1, name: "Main account", opening_balance: 1000 },
          { id: 2, name: "Other", opening_balance: 0 },
        ],
        subscriptions: [
          {
            id: 1,
            name: "Music",
            amount: 10,
            start_date: "2027-01-05",
            frequency: "monthly",
            active: 1,
            account_id: 1,
          },
        ],
        accountTransfers: [
          {
            id: 1,
            date: "2027-01-01",
            from_account_id: 1,
            to_account_id: 2,
            amount: 50,
            recurrence_frequency: "monthly",
            recurrence_active: 1,
          },
        ],
      }),
      asOf,
      1,
    );
    expect(projection.accountBalances.map(row => row.balance)).toEqual([820, 150]);
  });

  test("pays on Thursday when the month ends on a Sunday", () => {
    const date = getPreLastAvailableDay(2027, 0);
    expect([date.getMonth(), date.getDate()]).toEqual([0, 28]);
  });
});

describe("credit accounts", () => {
  const {
    getCreditAccountStatus,
  } = require("../src/utils/creditAccountSchedule");
  const card = {
    id: 2,
    name: "Visa",
    opening_balance: 0,
    account_type: "credit",
    credit_cut_day: 15,
    credit_payment_day: 5,
  };
  const data = overrides =>
    emptyData({
      accounts: [
        { id: 1, name: "Main account", opening_balance: 1000 },
        card,
      ],
      expenses: [
        {
          id: 1,
          date: "2026-11-10",
          name: "Purchase",
          value: 300,
          kind: "expense",
          account_id: 2,
        },
      ],
      ...overrides,
    });
  const statusOn = (date, overrides) => {
    const projection = getCashflowProjection(data(overrides), date, 120);
    return getCreditAccountStatus(card, projection, date);
  };

  test("owes the statement until the payment date in the following month", () => {
    expect(statusOn(new Date(2026, 10, 20, 12))).toMatchObject({
      nextCutDate: "2026-12-15",
      dueDate: "2026-12-05",
      daysUntilDue: 15,
      statementClosed: true,
      amountDue: 300,
      owedNow: 300,
      pastDueDate: null,
    });
  });

  test("subtracts payments made after the cut", () => {
    const status = statusOn(new Date(2026, 10, 20, 12), {
      accountTransfers: [
        {
          id: 1,
          date: "2026-11-18",
          from_account_id: 1,
          to_account_id: 2,
          amount: 120,
        },
      ],
    });
    expect(status.amountDue).toBe(180);
    expect(status.owedNow).toBe(180);
  });

  test("flags an unpaid statement after its deadline", () => {
    expect(statusOn(new Date(2026, 11, 10, 12))).toMatchObject({
      statementClosed: false,
      dueDate: "2027-01-05",
      amountDue: 300,
      pastDueAmount: 300,
      pastDueDate: "2026-12-05",
    });
  });

  test("keeps the payment date in the cut's month when it falls later", () => {
    const lateDue = { ...card, credit_cut_day: 5, credit_payment_day: 25 };
    const asOf = new Date(2026, 10, 10, 12);
    const projection = getCashflowProjection(
      data({
        accounts: [{ id: 1, name: "Main account", opening_balance: 1 }, lateDue],
      }),
      asOf,
      60,
    );
    expect(getCreditAccountStatus(lateDue, projection, asOf).dueDate).toBe(
      "2026-11-25",
    );
  });

  test("clamps a day that a short month does not have", () => {
    const monthEnd = { ...card, credit_cut_day: 31, credit_payment_day: 20 };
    const asOf = new Date(2027, 1, 10, 12);
    const projection = getCashflowProjection(data(), asOf, 60);
    expect(getCreditAccountStatus(monthEnd, projection, asOf).nextCutDate).toBe(
      "2027-02-28",
    );
  });

  test("does not raise overdraft warnings for money owed on a card", () => {
    const asOf = new Date(2026, 10, 20, 12);
    expect(getCashflowProjection(data(), asOf, 30).negativeAccounts).toEqual([]);
  });

  test("a card's debt cancelling the other openings keeps both balances", () => {
    const projection = getCashflowProjection(
      emptyData({
        salary: { amount: 0, balance: 777, fixed: 0 },
        accounts: [
          { id: 1, name: "Main account", opening_balance: 300 },
          { ...card, opening_balance: -300 },
        ],
      }),
      new Date(2026, 10, 20, 12),
      1,
    );
    expect(projection.todayBalance).toBe(0);
    expect(projection.accountBalances.map(row => row.balance)).toEqual([300, -300]);
  });
});

describe("savings group planned totals", () => {
  const { getSavingsGroupPlan } = require("../src/utils/savingsCalculations");
  const today = "2026-11-08";
  const saving = (date, value, extra = {}) => ({
    id: date,
    date,
    value,
    kind: "savings",
    ...extra,
  });

  test("adds future contributions through the last date", () => {
    expect(
      getSavingsGroupPlan(
        [saving("2026-12-31", 150), saving("2027-07-11", 100)],
        [],
        today,
      ),
    ).toEqual({ total: 250, lastDate: "2027-07-11", isOpenEnded: false });
  });

  test("subtracts money spent from the group and amounts used", () => {
    const plan = getSavingsGroupPlan(
      [saving("2026-10-01", 500, { savings_used: 50 }), saving("2027-01-01", 100)],
      [{ date: "2027-02-01", value: 120 }],
      today,
    );
    expect(plan.total).toBe(430);
  });

  test("counts a recurring contribution through its end date", () => {
    expect(
      getSavingsGroupPlan(
        [
          saving("2026-10-31", 10, {
            recurrence_frequency: "monthly",
            recurrence_end_date: "2026-12-31",
          }),
        ],
        [],
        today,
      ),
    ).toEqual({ total: 30, lastDate: "2026-12-31", isOpenEnded: false });
  });

  test("stops at a stopped recurrence and skips excluded dates", () => {
    expect(
      getSavingsGroupPlan(
        [
          saving("2026-08-15", 10, {
            recurrence_frequency: "monthly",
            recurrence_active: 0,
            recurrence_stopped_date: "2026-10-20",
            excluded_dates: "2026-09-15",
          }),
        ],
        [],
        today,
      ),
    ).toEqual({ total: 20, lastDate: "2026-10-15", isOpenEnded: false });
  });

  test("counts open-ended savings for two years and marks them", () => {
    expect(
      getSavingsGroupPlan(
        [saving("2026-11-01", 10, { recurrence_frequency: "monthly" })],
        [],
        today,
      ),
    ).toEqual({ total: 250, lastDate: "2028-11-08", isOpenEnded: true });
  });

  test("runs open-ended savings as far as a later dated contribution", () => {
    const plan = getSavingsGroupPlan(
      [
        saving("2026-11-01", 10, { recurrence_frequency: "monthly" }),
        saving("2029-01-15", 100),
      ],
      [],
      today,
    );
    expect(plan.lastDate).toBe("2029-01-15");
    expect(plan.total).toBe(10 * 27 + 100);
  });
});

describe("credit card payments", () => {
  const {
    getCreditPaymentSuggestion,
    getNextCreditPaymentDate,
  } = require("../src/utils/creditAccountSchedule");
  // Cut on the 18th, pay on the 3rd: purchases on 16 Dec are due 3 Jan.
  const card = {
    id: 3,
    name: "Card",
    opening_balance: 0,
    account_type: "credit",
    credit_cut_day: 18,
    credit_payment_day: 3,
  };
  const asOf = new Date(2026, 11, 2, 12);
  const data = overrides =>
    emptyData({
      accounts: [
        { id: 1, name: "Main account", opening_balance: 200000 },
        card,
      ],
      expenses: [
        { id: 1, date: "2026-12-16", name: "Debt", value: 89000, kind: "expense", account_id: 3 },
        { id: 2, date: "2026-12-16", name: "Food", value: 8000, kind: "expense", account_id: 3 },
      ],
      ...overrides,
    });

  test("schedules the next payment for the statement that closes next", () => {
    const projection = getCashflowProjection(data(), asOf, 120);
    expect(getNextCreditPaymentDate(card, projection, asOf)).toBe("2027-01-03");
    expect(
      getCreditPaymentSuggestion(card, projection, "2027-01-02", asOf),
    ).toMatchObject({
      cutDate: "2026-12-18",
      dueDate: "2027-01-03",
      statementAmount: 97000,
      suggestedAmount: 97000,
    });
  });

  test("a payment clears the card's debt from its date without changing the total", () => {
    const paid = data({
      accountTransfers: [
        { id: 1, date: "2027-01-02", from_account_id: 1, to_account_id: 3, amount: 97000 },
      ],
    });
    const projection = getCashflowProjection(paid, asOf, 120);
    const before = getAccountBalancesOnDate(projection, "2027-01-01", asOf);
    const after = getAccountBalancesOnDate(projection, "2027-01-02", asOf);
    expect(before.accounts.find(row => row.id === 3).balance).toBe(-97000);
    expect(after.accounts.find(row => row.id === 3).balance).toBe(0);
    expect(after.accounts.find(row => row.id === 1).balance).toBe(103000);
    expect(after.total).toBe(before.total);
    expect(
      getCreditPaymentSuggestion(card, projection, "2027-01-02", asOf)
        .statementAmount,
    ).toBe(0);
  });
});

describe("paused subscriptions", () => {
  const subscription = overrides => ({
    id: 1,
    name: "Streaming",
    amount: 10,
    account_id: 1,
    start_date: "2026-09-05",
    frequency: "monthly",
    active: 0,
    ...overrides,
  });
  const balanceOn = (sub, date) =>
    getCashflowProjection(
      emptyData({ subscriptions: [sub] }),
      new Date(2026, 11, 20, 12),
      30,
    ).balances.find(entry => entry.date === date)?.balance;

  test("keeps the charges made before the pause", () => {
    // Charged 5 Sep, 5 Oct and 5 Nov; paused on 10 Nov.
    expect(balanceOn(subscription({ paused_date: "2026-11-10" }), "2026-12-20")).toBe(70);
  });

  test("paused without a recorded date charges nothing, as before", () => {
    expect(balanceOn(subscription(), "2026-12-20")).toBe(100);
  });

  test("an active subscription keeps charging", () => {
    expect(balanceOn(subscription({ active: 1 }), "2026-12-20")).toBe(60);
  });
});

describe("savings used from a group", () => {
  const {
    getGroupSavingsAvailable,
  } = require("../src/utils/savingsCalculations");
  const expenses = [
    { id: 1, date: "2026-10-31", name: "Bus", value: 14800, kind: "savings", is_savings: 1, account_id: 1, tag_ids: "1", recurrence_frequency: "monthly" },
    { id: 2, date: "2026-11-05", name: "Ride", value: 500, kind: "savings_use", is_savings_withdrawal: 1, account_id: 1, tag_ids: "1" },
    { id: 3, date: "2026-11-06", name: "Ride", value: 500, kind: "savings_use", is_savings_withdrawal: 1, account_id: 1, tag_ids: "1" },
    { id: 4, date: "2026-11-06", name: "Other goal", value: 1000, kind: "savings", is_savings: 1, account_id: 1, tag_ids: "2" },
    { id: 5, date: "2026-11-07", name: "Untagged", value: 300, kind: "savings", is_savings: 1, account_id: 2, tag_ids: "" },
  ];

  test("adds every use instead of replacing the last one", () => {
    expect(
      getGroupSavingsAvailable(expenses, { tagId: 1, accountId: 1, asOfDate: "2026-12-02" }),
    ).toBe(14800 * 2 - 1000);
  });

  test("counts only uses made by the date", () => {
    expect(
      getGroupSavingsAvailable(expenses, { tagId: 1, accountId: 1, asOfDate: "2026-11-05" }),
    ).toBe(14800 - 500);
  });

  test("keeps groups, accounts and untagged savings apart", () => {
    expect(getGroupSavingsAvailable(expenses, { tagId: 2, accountId: 1, asOfDate: "2026-12-02" })).toBe(1000);
    expect(getGroupSavingsAvailable(expenses, { tagId: 1, accountId: 2, asOfDate: "2026-12-02" })).toBe(0);
    expect(getGroupSavingsAvailable(expenses, { tagId: null, accountId: 2, asOfDate: "2026-12-02" })).toBe(300);
  });
});
