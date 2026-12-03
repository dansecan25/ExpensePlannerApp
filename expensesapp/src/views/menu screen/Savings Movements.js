import React, { useMemo, useState } from "react";
import { accountLabel, t, useLanguage } from "../../i18n/i18n";
import { Alert, ScrollView, StyleSheet, View } from "react-native";
import Dropdown from "../../components/customDropdown/CustomDropdown";
import { SafeAreaView } from "react-native-safe-area-context";

import CustomButton from "../../components/customButton/customButton";
import CustomText from "../../components/customText/customText";
import CustomTextInput from "../../components/customTextInput/customTextInput";
import { dropdownStyles } from "../../components/customDropdown/dropdownStylesCustom";
import {
  assignSavingsMovementTag,
  createSavingsGroupTag,
  deleteExpense,
  deleteSavingsGroupTag,
  getLocalDate,
  insertExpense,
} from "../../utils/database_connector";
import { formatDisplayDate } from "../../utils/dateFormatting";
import {
  getRecurringDeductionOccurrenceDates,
  parseExcludedDates,
} from "../../utils/recurringDeductionSchedule";
import {
  getGroupSavingsAvailable,
  getSavingsAvailableAsOfDate,
  getSavingsGroupPlan,
} from "../../utils/savingsCalculations";
import {
  dateOptions,
  EntryCard,
  money,
  plannedTotalLabel,
  Section,
  styles,
  useFinanceData,
} from "./Shared";

const getTagIds = movement =>
  String(movement.tag_ids || "")
    .split(",")
    .filter(Boolean)
    .map(Number);

const getTagNames = movement =>
  String(movement.tags || "")
    .split(",")
    .map(name => name.trim())
    .filter(Boolean);

const getSavingsAdditionsAsOfToday = (movements, today) =>
  movements.flatMap(movement => {
    const firstDate = movement.date.slice(0, 10);
    if (firstDate > today) {
      return [];
    }
    const firstAddition = { ...movement, date: firstDate };
    if (!movement.recurrence_frequency) {
      return [firstAddition];
    }
    const firstAdditions = parseExcludedDates(movement.excluded_dates).has(
      firstDate,
    )
      ? []
      : [firstAddition];
    const recurringDates = getRecurringDeductionOccurrenceDates(
      movement,
      firstDate,
      today,
    );
    return [
      ...firstAdditions,
      ...recurringDates.map(date => ({
        ...movement,
        id: `${movement.id}-${date}`,
        date,
        isRecurringOccurrence: true,
      })),
    ];
  });

export default function SavingsMovementsScreen({ navigation }) {
  useLanguage();
  const { data, error, reload } = useFinanceData();
  const [isCreatingGroup, setIsCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [useDrafts, setUseDrafts] = useState({});
  const [savingUseFor, setSavingUseFor] = useState(null);
  const currency = data?.salary?.currency || "";
  const savingsMovements = useMemo(
    () =>
      (data?.expenses || []).filter(
        movement =>
          movement.kind === "savings" ||
          (movement.kind === "expense" && Number(movement.is_savings)),
      ),
    [data],
  );
  const spendingMovements = useMemo(
    () =>
      (data?.expenses || []).filter(
        movement =>
          (movement.kind === "expense" &&
            Number(movement.is_savings_withdrawal) === 1) ||
          movement.kind === "savings_use",
      ),
    [data],
  );
  const today = getLocalDate();
  const savingsAdditionsToDate = useMemo(
    () => getSavingsAdditionsAsOfToday(savingsMovements, today),
    [savingsMovements, today],
  );
  const activeSavingsRecurrences = useMemo(
    () =>
      savingsMovements.filter(
        movement => movement.recurrence_frequency,
      ),
    [savingsMovements],
  );
  const groups = useMemo(() => {
    const byTag = new Map();
    for (const tag of data?.tags || []) {
      byTag.set(tag.id, {
        id: tag.id,
        name: tag.name,
        additions: [],
        scheduled: [],
        planned: [],
        spending: [],
        isSavingsGroup: Number(tag.is_savings_group) === 1,
      });
    }
    const groupsByName = new Map(
      [...byTag.values()].map(group => [group.name.toLocaleLowerCase(), group]),
    );
    const untagged = {
      id: null,
      name: t("Untagged savings"),
      additions: [],
      scheduled: [],
      planned: [],
      spending: [],
    };
    // Tag ids are authoritative; the joined names only cover old rows, and
    // would split a tag whose name contains a comma into phantom groups.
    const namesWithoutIds = movement =>
      getTagIds(movement).length ? [] : getTagNames(movement);
    const groupsForMovement = movement => {
      const movementGroups = getTagIds(movement)
        .map(tagId => byTag.get(tagId))
        .filter(Boolean);
      for (const tagName of namesWithoutIds(movement)) {
        let group = groupsByName.get(tagName.toLocaleLowerCase());
        if (!group) {
          group = {
            id: `legacy-${tagName}`,
            name: tagName,
            additions: [],
            scheduled: [],
            planned: [],
            spending: [],
          };
          byTag.set(group.id, group);
          groupsByName.set(tagName.toLocaleLowerCase(), group);
        }
        if (!movementGroups.includes(group)) {
          movementGroups.push(group);
        }
      }
      return movementGroups;
    };

    for (const movement of savingsAdditionsToDate) {
      const movementGroups = groupsForMovement(movement);
      if (!movementGroups.length) {
        untagged.additions.push(movement);
      } else {
        for (const group of movementGroups) {
          group.additions.push(movement);
        }
      }
    }
    // Future-dated savings are listed under their group but not counted as
    // available yet; every movement counts toward the group's planned total.
    for (const movement of savingsMovements) {
      const movementGroups = groupsForMovement(movement);
      for (const group of movementGroups.length ? movementGroups : [untagged]) {
        group.planned.push(movement);
        if (movement.date.slice(0, 10) > today) {
          group.scheduled.push(movement);
        }
      }
    }
    for (const movement of spendingMovements) {
      for (const group of groupsForMovement(movement)) {
        if (
          group.additions.length ||
          group.scheduled.length ||
          group.isSavingsGroup
        ) {
          group.spending.push(movement);
        }
      }
    }
    return [
      ...[...byTag.values()].filter(
        group =>
          group.additions.length ||
          group.scheduled.length ||
          group.isSavingsGroup,
      ),
      ...(untagged.additions.length || untagged.scheduled.length
        ? [untagged]
        : []),
    ];
  }, [
    data?.tags,
    savingsAdditionsToDate,
    savingsMovements,
    spendingMovements,
    today,
  ]);
  const savingsAvailable = getSavingsAvailableAsOfDate(
    savingsMovements,
    today,
  ) -
    spendingMovements
      .filter(movement => movement.date.slice(0, 10) <= today)
      .reduce((total, movement) => total + Number(movement.value || 0), 0);
  const accountNames = new Map(
    (data?.accounts || []).map(account => [account.id, account.name]),
  );
  const savingsByAccount = useMemo(() => {
    const byAccount = new Map();
    for (const movement of savingsAdditionsToDate) {
      const accountId = movement.account_id;
      if (accountId === null || accountId === undefined) {
        continue;
      }
      byAccount.set(
        accountId,
        Number(byAccount.get(accountId) || 0) +
          Number(movement.value || 0) -
          (movement.isRecurringOccurrence
            ? 0
            : Number(movement.savings_used || 0)),
      );
    }
    for (const movement of spendingMovements) {
      if (movement.date.slice(0, 10) > today) {
        continue;
      }
      byAccount.set(
        movement.account_id,
        Number(byAccount.get(movement.account_id) || 0) -
          Number(movement.value || 0),
      );
    }
    return byAccount;
  }, [savingsAdditionsToDate, spendingMovements, today]);
  const tagOptions = (data?.tags || []).map(tag => ({
    label: tag.name,
    value: tag.id,
  }));

  const assignTag = async (movement, tagId) => {
    try {
      await assignSavingsMovementTag(movement.id, tagId);
      await reload();
    } catch (assignError) {
      console.error("Failed to assign savings movement tag:", assignError);
      Alert.alert(t("Could not assign tag"), t("Please try again."));
    }
  };

  const groupKey = group => String(group.id ?? "untagged");
  // Only real tags and untagged savings can be matched to new usage entries.
  const canRecordUse = group => group.id === null || typeof group.id === "number";
  const groupAccountsWithSavings = group =>
    (data?.accounts || [])
      .map(account => ({
        account,
        available: getGroupSavingsAvailable(data?.expenses || [], {
          tagId: group.id,
          accountId: account.id,
          asOfDate: today,
        }),
      }))
      .filter(entry => entry.available > 0.005)
      .sort((left, right) => right.available - left.available);
  const updateUseDraft = (group, changes) =>
    setUseDrafts(current => ({
      ...current,
      [groupKey(group)]: { ...current[groupKey(group)], ...changes },
    }));

  const recordUse = async group => {
    const draft = useDrafts[groupKey(group)] || {};
    const sources = groupAccountsWithSavings(group);
    const accountId = group.selectedAccountId ?? draft.accountId;
    const source =
      sources.find(entry => entry.account.id === accountId) ?? sources[0];
    const amount = Number(String(draft.amount ?? "").replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0) {
      Alert.alert(
        t("Check savings used"),
        t("Enter how much you used as a positive amount."),
      );
      return;
    }
    if (!source || amount > source.available + 0.005) {
      Alert.alert(
        t("Check savings used"),
        t("The amount used cannot exceed savings currently available in this account."),
      );
      return;
    }
    setSavingUseFor(groupKey(group));
    try {
      await insertExpense(
        draft.note?.trim() || t("Savings used"),
        amount,
        null,
        typeof group.id === "number" ? [group.id] : [],
        source.account.id,
        today,
        "",
        { kind: "savings_use", isSavingsWithdrawal: true },
      );
      setUseDrafts(current => {
        const updated = { ...current };
        delete updated[groupKey(group)];
        return updated;
      });
      await reload();
    } catch (saveError) {
      console.error("Failed to record savings use:", saveError);
      Alert.alert(
        t("Could not update savings usage"),
        saveError instanceof Error ? saveError.message : t("Please try again."),
      );
    } finally {
      setSavingUseFor(null);
    }
  };

  const confirmDeleteUse = movement =>
    Alert.alert(
      t("Delete savings use"),
      t('Delete "{name}" ({amount})? The amount goes back to the group\'s available savings.', {
        name: movement.name,
        amount: money(movement.value, currency),
      }),
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Delete"),
          style: "destructive",
          onPress: async () => {
            try {
              await deleteExpense(movement.id);
              await reload();
            } catch (deleteError) {
              console.error("Failed to delete savings use:", deleteError);
              Alert.alert(t("Could not delete movement"), t("Please try again."));
            }
          },
        },
      ],
    );

  const showGroupHelp = group =>
    Alert.alert(
      t("Using money from a savings group"),
      [
        t("Money you save is taken out of its account when you save it, so spending it later must not take it out again."),
        t("• Record use: type an amount (and an optional note) and press it. Every use is kept as its own entry and they add up, so you can record 500 today and another 500 later."),
        t("• Record expense from this group: the same thing with the full form, to choose a date, name, account, or description."),
        t("Neither of them changes your account balances; they only lower what is available in \"{name}\".", { name: group.name }),
        t("• Add savings to this group: moves more money from an account into this group. That one does lower the account's balance."),
      ].join("\n\n"),
    );

  const createGroup = async () => {
    if (!newGroupName.trim()) {
      Alert.alert(
        t("Enter a group name"),
        t("Name the savings group before creating it."),
      );
      return;
    }
    try {
      await createSavingsGroupTag(newGroupName.trim());
      setNewGroupName("");
      setIsCreatingGroup(false);
      await reload();
    } catch (createError) {
      console.error("Failed to create savings group:", createError);
      Alert.alert(
        t("Could not create savings group"),
        createError instanceof Error ? createError.message : t("Please try again."),
      );
    }
  };

  const confirmDeleteMovement = movement =>
    Alert.alert(
      t("Delete savings movement"),
      t('Delete the {amount} savings addition "{name}"?', {
        amount: money(movement.value, currency),
        name: movement.name,
      }),
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Delete"),
          style: "destructive",
          onPress: async () => {
            try {
              await deleteExpense(movement.id);
              await reload();
            } catch (deleteError) {
              console.error("Failed to delete savings movement:", deleteError);
              Alert.alert(t("Could not delete movement"), t("Please try again."));
            }
          },
        },
      ],
    );

  const confirmDeleteGroup = group =>
    Alert.alert(
      t("Delete savings group"),
      t('Remove the "{name}" savings group? Its savings additions will remain in history as untagged savings.', { name: group.name }),
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Delete group"),
          style: "destructive",
          onPress: async () => {
            try {
              await deleteSavingsGroupTag(group.id);
              await reload();
            } catch (deleteError) {
              console.error("Failed to delete savings group:", deleteError);
              Alert.alert(t("Could not delete savings group"), t("Please try again."));
            }
          },
        },
      ],
    );

  const addSpending = group =>
    navigation.navigate("Add general expense", {
      initialTagId: typeof group.id === "number" ? group.id : null,
      initialTagName: group.id === null ? "" : group.name,
      initialSavingsWithdrawal: true,
    });

  const addSavingsToGroup = group =>
    navigation.navigate("Add general expense", {
      initialKind: "savings",
      initialTagId: typeof group.id === "number" ? group.id : null,
      initialTagName: group.id === null ? "" : group.name,
    });

  const renderUseForm = group => {
    const draft = useDrafts[groupKey(group)] || {};
    const sources = groupAccountsWithSavings(group);
    if (!sources.length) {
      return dateOptions(t("Nothing available to use in this group yet."));
    }
    const selectedAccountId = sources.some(
      entry => entry.account.id === draft.accountId,
    )
      ? draft.accountId
      : sources[0].account.id;
    return (
      <View style={localStyles.useForm}>
        <CustomText type="body4" text={t("Record money used today")} />
        <CustomTextInput
          keyboardType="decimal-pad"
          placeholder={t("Amount used")}
          setValue={value => updateUseDraft(group, { amount: value })}
          style={styles.inputSpacing}
          value={draft.amount ?? ""}
        />
        <CustomTextInput
          placeholder={t("What was it for? (optional)")}
          setValue={value => updateUseDraft(group, { note: value })}
          style={styles.inputSpacing}
          value={draft.note ?? ""}
        />
        {sources.length > 1 ? (
          <Dropdown
            data={sources.map(entry => ({
              label: `${accountLabel(entry.account.name)} · ${money(
                entry.available,
                currency,
              )}`,
              value: entry.account.id,
            }))}
            dropdownPosition="bottom"
            keyboardAvoiding={false}
            labelField="label"
            onChange={item => updateUseDraft(group, { accountId: item.value })}
            placeholder={t("Select account")}
            placeholderStyle={dropdownStyles.placeholderText}
            selectedTextStyle={dropdownStyles.selectedText}
            style={[dropdownStyles.input, styles.inputSpacing]}
            value={selectedAccountId}
            valueField="value"
          />
        ) : (
          dateOptions(
            t("From {account} · {amount} available", {
              account: accountLabel(sources[0].account.name),
              amount: money(sources[0].available, currency),
            }),
          )
        )}
        <CustomButton
          disabled={savingUseFor === groupKey(group)}
          onPress={() =>
            recordUse({ ...group, selectedAccountId })
          }
          style={styles.inlineButton}
          text={
            savingUseFor === groupKey(group) ? t("Saving...") : t("Record use")
          }
        />
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <CustomText type="header2" text={t("Savings Movements")} />
        <CustomText
          type="body1"
          text={t("Review savings additions and record when money is used from a goal.")}
          style={styles.intro}
        />
        <EntryCard title={t("Savings available as of today")}>
          {dateOptions(money(savingsAvailable, currency))}
          {(data?.accounts || []).map(account => (
            <View key={account.id} style={styles.savingItem}>
              {dateOptions(
                `${accountLabel(account.name)}: ${money(
                  savingsByAccount.get(account.id) || 0,
                  currency,
                )}`,
              )}
            </View>
          ))}
        </EntryCard>
        <Section title={t("Recurring savings")}>
          {activeSavingsRecurrences.map(movement => (
            <EntryCard
              key={movement.id}
              title={`${movement.name} · ${money(movement.value, currency)}`}
            >
              {dateOptions(`${t(movement.recurrence_frequency)} · ${Number(
                movement.recurrence_active ?? 1,
              ) !== 1
                ? movement.recurrence_stopped_date
                  ? t("stopped {date}", { date: formatDisplayDate(movement.recurrence_stopped_date) })
                  : t("stopped")
                : movement.recurrence_end_date &&
                    movement.recurrence_end_date < today
                  ? t("ended {date}", { date: formatDisplayDate(movement.recurrence_end_date) })
                  : movement.recurrence_end_date
                    ? t("until {date}", { date: formatDisplayDate(movement.recurrence_end_date) })
                    : t("ongoing")}`)}
              {dateOptions(
                t("Account: {name}", {
                  name: accountLabel(
                    accountNames.get(movement.account_id) || "Main account",
                  ),
                }),
              )}
            </EntryCard>
          ))}
          {activeSavingsRecurrences.length === 0
            ? dateOptions(t("No recurring savings movements."))
            : null}
        </Section>
        <Section>
          <View style={localStyles.groupHeading}>
            <CustomText type="header3" text={t("Savings groups")} />
            <CustomButton
              onPress={() => setIsCreatingGroup(value => !value)}
              style={localStyles.addGroupButton}
              text="+"
              type="secondary"
            />
          </View>
          {isCreatingGroup ? (
            <View style={localStyles.createGroupForm}>
              <CustomTextInput
                autoCapitalize="words"
                placeholder={t("Savings group name")}
                setValue={setNewGroupName}
                value={newGroupName}
              />
              <View style={styles.buttonRow}>
                <CustomButton
                  onPress={createGroup}
                  style={styles.smallButton}
                  text={t("Create group")}
                />
                <CustomButton
                  onPress={() => {
                    setIsCreatingGroup(false);
                    setNewGroupName("");
                  }}
                  style={styles.smallButton}
                  text={t("Cancel")}
                  type="secondary"
                />
              </View>
            </View>
          ) : null}
          {error ? dateOptions(t("Could not load savings movements.")) : null}
          {groups.map(group => {
            const groupTotal = group.additions.reduce(
              (total, movement) => total + Number(movement.value || 0),
              0,
            ) -
              group.additions
                .filter(movement => !movement.isRecurringOccurrence)
                .reduce(
                  (total, movement) =>
                    total + Number(movement.savings_used || 0),
                  0,
                ) -
              group.spending
                .filter(movement => movement.date.slice(0, 10) <= today)
                .reduce(
                  (total, movement) => total + Number(movement.value || 0),
                  0,
                );
            const plan = getSavingsGroupPlan(
              group.planned,
              group.spending,
              today,
            );
            return (
              <EntryCard key={group.id ?? "untagged"} title={group.name}>
                {dateOptions(t("Available: {amount}", { amount: money(groupTotal, currency) }))}
                {plan
                  ? dateOptions(plannedTotalLabel(plan, currency))
                  : null}
                {canRecordUse(group) ? renderUseForm(group) : null}
                <View style={localStyles.actionRow}>
                  <CustomButton
                    onPress={() => addSpending(group)}
                    style={localStyles.actionButton}
                    text={t("Record expense from this group")}
                    type="secondary"
                  />
                  <CustomButton
                    accessibilityLabel={t("What does this do?")}
                    onPress={() => showGroupHelp(group)}
                    style={localStyles.helpButton}
                    text="?"
                    type="secondary"
                  />
                </View>
                <CustomButton
                  onPress={() => addSavingsToGroup(group)}
                  style={styles.inlineButton}
                  text={t("Add savings to this group")}
                  type="secondary"
                />
                {typeof group.id === "number" ? (
                  <CustomButton
                    onPress={() => confirmDeleteGroup(group)}
                    style={styles.inlineButton}
                    text={t("Delete savings group")}
                    type="warning"
                  />
                ) : null}
                {group.additions.map(movement => (
                  <View key={movement.id} style={styles.savingItem}>
                    {dateOptions(
                      `${formatDisplayDate(movement.date)} · ${movement.name}${
                        movement.isRecurringOccurrence
                          ? ` · ${t("Recurring contribution")}`
                          : ""
                      } · ${money(
                        movement.value,
                        currency,
                      )}`,
                    )}
                    {!movement.isRecurringOccurrence ? (
                      <>
                        <CustomButton
                          onPress={() => confirmDeleteMovement(movement)}
                          style={styles.inlineButton}
                          text={t("Delete movement")}
                          type="warning"
                        />
                      </>
                    ) : null}
                    {group.id === null &&
                    !getTagIds(movement).length &&
                    !movement.isRecurringOccurrence &&
                    tagOptions.length ? (
                      <Dropdown
                        data={tagOptions}
                        dropdownPosition="bottom"
                        keyboardAvoiding={false}
                        labelField="label"
                        onChange={item => assignTag(movement, item.value)}
                        placeholder={t("Assign existing tag")}
                        placeholderStyle={dropdownStyles.placeholderText}
                        selectedTextStyle={dropdownStyles.selectedText}
                        style={[dropdownStyles.input, styles.inputSpacing]}
                        value={null}
                        valueField="value"
                      />
                    ) : null}
                  </View>
                ))}
                {group.scheduled.map(movement => (
                  <View key={`scheduled-${movement.id}`} style={styles.savingItem}>
                    {dateOptions(
                      t("Scheduled {date} · {name} · {amount}", {
                        date: formatDisplayDate(movement.date),
                        name: movement.name,
                        amount: money(movement.value, currency),
                      }),
                    )}
                    {group.id === null && tagOptions.length ? (
                      <Dropdown
                        data={tagOptions}
                        dropdownPosition="bottom"
                        keyboardAvoiding={false}
                        labelField="label"
                        onChange={item => assignTag(movement, item.value)}
                        placeholder={t("Assign existing tag")}
                        placeholderStyle={dropdownStyles.placeholderText}
                        selectedTextStyle={dropdownStyles.selectedText}
                        style={[dropdownStyles.input, styles.inputSpacing]}
                        value={null}
                        valueField="value"
                      />
                    ) : null}
                  </View>
                ))}
                {group.spending.length ? (
                  <View style={styles.savingItem}>
                    <CustomText
                      type="body4"
                      text={t("Money used from this group")}
                    />
                    {group.spending.map(movement => (
                      <View key={movement.id} style={localStyles.useRow}>
                        <View style={localStyles.useText}>
                          {dateOptions(
                            `${formatDisplayDate(movement.date)} · ${movement.name} · -${money(
                              movement.inflated_value ?? movement.value,
                              currency,
                            )}${
                              movement.date.slice(0, 10) > today
                                ? ` · ${t("scheduled")}`
                                : ""
                            }`,
                          )}
                        </View>
                        <CustomButton
                          accessibilityLabel={t("Delete {name}", { name: movement.name })}
                          onPress={() => confirmDeleteUse(movement)}
                          style={localStyles.deleteUseButton}
                          text="✕"
                          type="warning"
                        />
                      </View>
                    ))}
                    {dateOptions(
                      t("Used so far: {amount}", {
                        amount: money(
                          group.spending
                            .filter(movement => movement.date.slice(0, 10) <= today)
                            .reduce(
                              (total, movement) => total + Number(movement.value || 0),
                              0,
                            ),
                          currency,
                        ),
                      }),
                    )}
                  </View>
                ) : null}
              </EntryCard>
            );
          })}
          {groups.length === 0
            ? dateOptions(t("Mark an expense as savings to create a savings group."))
            : null}
        </Section>
      </ScrollView>
    </SafeAreaView>
  );
}

const localStyles = StyleSheet.create({
  groupHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  addGroupButton: {
    minWidth: 48,
    minHeight: 40,
    paddingVertical: 4,
  },
  createGroupForm: {
    marginTop: 12,
  },
  useForm: {
    marginTop: 12,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 10,
  },
  actionButton: {
    flexShrink: 1,
  },
  helpButton: {
    minWidth: 44,
    minHeight: 40,
    paddingVertical: 4,
  },
  useRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  useText: {
    flex: 1,
  },
  deleteUseButton: {
    minWidth: 40,
    minHeight: 36,
    paddingVertical: 2,
    marginTop: 6,
  },
});
