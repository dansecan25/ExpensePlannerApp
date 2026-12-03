import React, { useEffect, useState } from "react";
import { accountLabel, t, useLanguage } from "../i18n/i18n";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Dropdown from "../components/customDropdown/CustomDropdown";

import CustomButton from "../components/customButton/customButton";
import CustomCheckbox from "../components/customCheckbox/customCheckbox";
import CustomText from "../components/customText/customText";
import CustomTextInput from "../components/customTextInput/customTextInput";
import DatePicker from "../components/datePicker/DatePicker";
import { dropdownStyles } from "../components/customDropdown/dropdownStylesCustom";
import {
  createAccountTransfer,
  createTag,
  getAccountsCreated,
  getAllTags,
  getCashflowData,
  getLocalDate,
  isValidLocalDate,
  insertExpense,
} from "../utils/database_connector";
import {
  getAccountBalancesOnDate,
  getCashflowProjection,
  getDeductionAffordabilityRiskWithinSixMonths,
} from "../utils/financeCalculations";
import {
  getCreditPaymentSuggestion,
  getNextCreditPaymentDate,
  isCreditAccount,
} from "../utils/creditAccountSchedule";
import { formatDisplayDate } from "../utils/dateFormatting";
import { getGroupSavingsAvailable } from "../utils/savingsCalculations";
import { confirmProjectedNegativeBalance } from "../utils/financeWarnings";
import { getColors } from "../utils/color-picker";
import { useTheme } from "../utils/themeContext";
import { useKeyboardReveal } from "../utils/useKeyboardReveal";

const TransactionForm = ({
  navigation,
  mode = "today",
  initialTagId = null,
  initialTagName = "",
  initialSavingsWithdrawal = false,
  initialKind = null,
}) => {
  useLanguage();
  useTheme();
  const { contentInsetStyle, recordFieldLayout, revealField, scrollRef } =
    useKeyboardReveal();
  const isVariation = mode === "variation";
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [date, setDate] = useState(getLocalDate());
  const [kind, setKind] = useState(
    initialSavingsWithdrawal ? "savings_use" : initialKind || "expense",
  );
  const [accounts, setAccounts] = useState([]);
  const [accountRows, setAccountRows] = useState([]);
  const [creditAccountId, setCreditAccountId] = useState(null);
  const [payFromAccountId, setPayFromAccountId] = useState(null);
  const [amountEdited, setAmountEdited] = useState(false);
  const [financeData, setFinanceData] = useState(null);
  const [tags, setTags] = useState([]);
  const [accountId, setAccountId] = useState(null);
  const [tagId, setTagId] = useState(initialTagId);
  const [tagQuery, setTagQuery] = useState(initialTagName);
  const [tagMenuOpen, setTagMenuOpen] = useState(false);
  const [tagColorOpen, setTagColorOpen] = useState(false);
  const [tagColor, setTagColor] = useState("#4261a0");
  const [isInflated, setIsInflated] = useState(false);
  const [inflatedAmount, setInflatedAmount] = useState("");
  const [isRecurringDeduction, setIsRecurringDeduction] = useState(false);
  const [recurrenceFrequency, setRecurrenceFrequency] = useState("monthly");
  const [recurrenceEndDate, setRecurrenceEndDate] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let isMounted = true;
    const loadOptions = async () => {
      try {
        const [loadedAccounts, tagRows, loadedFinanceData] = await Promise.all([
          getAccountsCreated(),
          getAllTags(),
          // Only needed for credit payments; the form still works without it.
          getCashflowData().catch(dataError => {
            console.error("Failed to load balances for the form:", dataError);
            return null;
          }),
        ]);
        if (isMounted) {
          const defaultAccount =
            loadedAccounts.find(
              account =>
                account.name.trim().toLocaleLowerCase() === "main account",
            ) || loadedAccounts[0];
          setAccountRows(loadedAccounts);
          setFinanceData(loadedFinanceData);
          setAccounts(
            loadedAccounts.map(account => ({
              label: accountLabel(account.name),
              value: account.id,
            })),
          );
          setAccountId(current => current ?? defaultAccount?.id ?? null);
          const firstCredit = loadedAccounts.find(isCreditAccount);
          const firstBank =
            [defaultAccount, ...loadedAccounts].find(
              account => account && !isCreditAccount(account),
            ) ?? null;
          setCreditAccountId(current => current ?? firstCredit?.id ?? null);
          setPayFromAccountId(current => current ?? firstBank?.id ?? null);
          setTags(
            tagRows.map(tag => ({
              label: tag.name,
              value: tag.id,
              color: tag.color,
            })),
          );
        }
      } catch (error) {
        console.error("Failed to load transaction options:", error);
        Alert.alert(t("Could not load accounts and tags"), t("Please try again."));
      }
    };
    loadOptions();
    return () => {
      isMounted = false;
    };
  }, []);

  const isCreditPayment = kind === "credit_payment";
  const creditAccounts = accountRows.filter(isCreditAccount);
  const creditAccount =
    creditAccounts.find(account => account.id === creditAccountId) ?? null;
  const creditOptions = creditAccounts.map(account => ({
    label: accountLabel(account.name),
    value: account.id,
  }));
  const payFromOptions = accountRows
    .filter(account => !isCreditAccount(account))
    .map(account => ({ label: accountLabel(account.name), value: account.id }));
  const currency = financeData?.salary?.currency || "";
  const formatAmount = value =>
    `${Number(value || 0).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} ${currency}`.trim();
  const creditProjection = React.useMemo(
    () =>
      isCreditPayment && financeData && creditAccount
        ? getCashflowProjection(financeData, new Date())
        : null,
    [isCreditPayment, financeData, creditAccount],
  );
  const creditSuggestion =
    creditProjection && creditAccount && isValidLocalDate(date)
      ? getCreditPaymentSuggestion(creditAccount, creditProjection, date)
      : null;

  // Choosing a card starts the payment on its next due date for what is owed.
  useEffect(() => {
    if (!isCreditPayment || !creditProjection || !creditAccount) {
      return;
    }
    const dueDate = getNextCreditPaymentDate(creditAccount, creditProjection);
    if (dueDate) {
      setDate(dueDate);
    }
    setAmountEdited(false);
  }, [isCreditPayment, creditProjection, creditAccount]);
  useEffect(() => {
    if (isCreditPayment && !amountEdited && creditSuggestion) {
      const suggested = Math.round(creditSuggestion.suggestedAmount * 100) / 100;
      setAmount(suggested > 0 ? String(suggested) : "");
    }
  }, [isCreditPayment, amountEdited, creditSuggestion?.suggestedAmount]); // eslint-disable-line react-hooks/exhaustive-deps

  const normalizedTagQuery = tagQuery.trim().toLocaleLowerCase();
  const matchingTags = tags.filter(tag =>
    tag.label.toLocaleLowerCase().includes(normalizedTagQuery),
  );
  const exactTag = tags.find(
    tag => tag.label.toLocaleLowerCase() === normalizedTagQuery,
  );
  const canCreateTag = normalizedTagQuery.length > 0 && !exactTag;
  const validTagColor = /^#[0-9a-fA-F]{6}$/.test(tagColor);
  const tagColors = [
    "#4261A0",
    "#2E7D5B",
    "#D97706",
    "#B54747",
    "#7B61A8",
    "#287A8C",
    "#6B7280",
  ];

  const selectTag = tag => {
    setTagId(tag.value);
    setTagQuery(tag.label);
    setTagColor(tag.color || "#4261a0");
    setTagMenuOpen(false);
    setTagColorOpen(false);
  };

  const handleTagSubmit = async () => {
    const normalizedName = tagQuery.trim();
    if (!normalizedName) {
      return;
    }
    if (exactTag) {
      selectTag(exactTag);
      return;
    }
    if (!/^#[0-9a-fA-F]{6}$/.test(tagColor)) {
      Alert.alert(t("Invalid tag color"), t("Enter a six-digit hexadecimal color."));
      return;
    }

    try {
      const createdTag = await createTag(normalizedName, tagColor);
      const option = {
        label: createdTag.name,
        value: createdTag.id,
        color: createdTag.color,
      };
      setTags(currentTags => {
        const withoutDuplicate = currentTags.filter(
          tag => tag.value !== option.value,
        );
        return [...withoutDuplicate, option].sort((left, right) =>
          left.label.localeCompare(right.label),
        );
      });
      selectTag(option);
    } catch (error) {
      console.error("Failed to create transaction tag:", error);
      Alert.alert(
        t("Could not create tag"),
        error instanceof Error ? error.message : t("Please try again."),
      );
    }
  };

  const numericAmount = Number(amount);
  const numericInflatedAmount = Number(inflatedAmount);
  const inflationValid =
    !isInflated ||
    (inflatedAmount.trim() !== "" &&
      Number.isFinite(numericInflatedAmount) &&
      numericInflatedAmount >= numericAmount);
  const canSave = isCreditPayment
    ? creditAccountId !== null &&
      payFromAccountId !== null &&
      Number.isFinite(numericAmount) &&
      numericAmount > 0 &&
      isValidLocalDate(date)
    : name.trim().length > 0 &&
    amount.trim().length > 0 &&
    Number.isFinite(numericAmount) &&
    numericAmount > 0 &&
    inflationValid &&
    isValidLocalDate(date) &&
    (!isRecurringDeduction ||
      !recurrenceEndDate ||
      (isValidLocalDate(recurrenceEndDate) && recurrenceEndDate >= date));

  const confirm = (title, message, confirmText) =>
    new Promise(resolve =>
      Alert.alert(
        title,
        message,
        [
          { text: t("Cancel"), style: "cancel", onPress: () => resolve(false) },
          { text: confirmText, onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      ),
    );

  const saveCreditPayment = async () => {
    if (!canSave) {
      Alert.alert(
        t("Check payment details"),
        t("Choose the credit card, the account paying it, a valid date, and a positive amount."),
      );
      return;
    }
    setIsSaving(true);
    try {
      const latestData = await getCashflowData();
      const projection = getCashflowProjection(
        latestData,
        new Date(),
        Math.max(
          730,
          Math.ceil(
            (new Date(`${date}T12:00:00`).getTime() - Date.now()) / 86400000,
          ) + 1,
        ),
      );
      const balances = getAccountBalancesOnDate(projection, date).accounts;
      const sourceBalance = Number(
        balances.find(account => account.id === payFromAccountId)?.balance || 0,
      );
      const sourceName = accountLabel(
        accountRows.find(account => account.id === payFromAccountId)?.name,
      );
      if (sourceBalance < numericAmount) {
        Alert.alert(
          t("Insufficient funds"),
          t("Only {amount} is projected in {account} on {date}.", {
            amount: formatAmount(sourceBalance),
            account: sourceName || t("the source account"),
            date: formatDisplayDate(date),
          }),
        );
        return;
      }
      const owed = Math.max(
        0,
        -Number(
          balances.find(account => account.id === creditAccountId)?.balance || 0,
        ),
      );
      if (
        numericAmount > owed + 0.005 &&
        !(await confirm(
          t("Pay more than owed?"),
          t("{card} is projected to owe {amount} on {date}. The extra will stay on the card as credit.", {
            card: accountLabel(creditAccount?.name),
            amount: formatAmount(owed),
            date: formatDisplayDate(date),
          }),
          t("Pay anyways"),
        ))
      ) {
        return;
      }
      await createAccountTransfer({
        date,
        fromAccountId: payFromAccountId,
        toAccountId: creditAccountId,
        amount: numericAmount,
        availableBalance: sourceBalance,
        description:
          description.trim() ||
          t("Credit card payment · {card}", {
            card: accountLabel(creditAccount?.name),
          }),
      });
      navigation.goBack();
    } catch (error) {
      console.error("Failed to save credit payment:", error);
      Alert.alert(
        t("Could not save payment"),
        error instanceof Error ? error.message : t("Please try again."),
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleSave = async () => {
    if (isCreditPayment) {
      await saveCreditPayment();
      return;
    }
    if (!canSave) {
      console.warn("[Transaction warning] Invalid transaction details.", {
        name,
        amount,
        date,
        type:
          kind === "income"
            ? "income"
            : kind === "savings"
              ? "savings"
              : "deduction",
        validDate: isValidLocalDate(date),
        inflationValid,
      });
      Alert.alert(
        t("Check transaction details"),
        t("Enter a name, a positive amount, a valid date, and an inflated amount no lower than the actual amount."),
      );
      return;
    }

    setIsSaving(true);
    try {
      const inflated = isInflated ? numericInflatedAmount : null;
      if (kind === "savings_use") {
        const latestData = await getCashflowData();
        const available = getGroupSavingsAvailable(latestData.expenses, {
          tagId,
          accountId,
          asOfDate: date,
        });
        if (numericAmount > available + 0.005) {
          Alert.alert(
            t("Not enough savings"),
            t("This group has {amount} saved in {account} on {date}. Use the account that holds the savings, or record a smaller amount.", {
              amount: formatAmount(Math.max(0, available)),
              account:
                accountLabel(
                  accountRows.find(account => account.id === accountId)?.name,
                ) || t("account"),
              date: formatDisplayDate(date),
            }),
          );
          return;
        }
      }
      if (kind !== "income" && kind !== "savings_use") {
        const financeData = await getCashflowData();
        const affordabilityRisk = getDeductionAffordabilityRiskWithinSixMonths(
          financeData,
          {
            date,
            name: name.trim(),
            amount: numericAmount,
            inflated_value: inflated,
            account_id: accountId,
            kind,
            recurrence_frequency: isRecurringDeduction
              ? recurrenceFrequency
              : null,
            recurrence_end_date:
              isRecurringDeduction && recurrenceEndDate
                ? recurrenceEndDate
                : null,
          },
        );
        if (affordabilityRisk.wouldGoNegative) {
          console.warn("[Transaction warning] Deduction override requested.", {
            name: name.trim(),
            amount: numericAmount,
            date,
            type: "deduction",
          });
          const continueDespiteRisk = await confirmProjectedNegativeBalance(
            affordabilityRisk,
            financeData.salary?.currency,
          );
          if (!continueDespiteRisk) {
            return;
          }
        }
      }

      let selectedTagIds = tagId === null ? [] : [tagId];
      if (kind !== "income" && tagId === null && tagQuery.trim()) {
        const savedTag = await createTag(tagQuery.trim(), tagColor);
        selectedTagIds = [savedTag.id];
      }

      await insertExpense(
        name,
        numericAmount,
        inflated,
        selectedTagIds,
        accountId,
        date,
        description,
        {
          kind,
          isSavings: kind === "savings",
          isSavingsWithdrawal: initialSavingsWithdrawal,
          recurrenceFrequency:
            kind !== "income" &&
            kind !== "savings_use" &&
            isRecurringDeduction
              ? recurrenceFrequency
              : null,
          recurrenceEndDate:
            kind !== "income" &&
            kind !== "savings_use" &&
            isRecurringDeduction
              ? recurrenceEndDate || null
              : null,
        },
      );
      navigation.goBack();
    } catch (error) {
      console.error("Failed to save transaction:", error);
      Alert.alert(
        t("Could not save transaction"),
        error instanceof Error ? error.message : t("Please try again."),
      );
    } finally {
      setIsSaving(false);
    }
  };

  const title = isCreditPayment
    ? t("Pay a credit card")
    : kind === "income"
      ? t("Record income")
      : kind === "savings_use"
        ? t("Record savings used")
        : kind === "savings"
          ? t("Add to savings")
          : isVariation
            ? t("Record a deduction")
            : t("In what did you spend money today?");

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={[styles.content, contentInsetStyle]}
        keyboardShouldPersistTaps="handled"
        ref={scrollRef}
        showsVerticalScrollIndicator={false}
      >
        <CustomText type="header2" text={title} style={styles.title} />
        {!initialSavingsWithdrawal && (
          <>
            <CustomText type="body3" text={t("Transaction type")} />
            <View style={styles.choiceRow}>
              <CustomButton
                onPress={() => setKind("expense")}
                style={styles.choice}
                text={t("Deduction")}
                type={kind === "expense" ? "primary" : "secondary"}
              />
              <CustomButton
                onPress={() => {
                  setKind("savings");
                  setIsInflated(false);
                }}
                style={styles.choice}
                text={t("Savings")}
                type={kind === "savings" ? "primary" : "secondary"}
              />
              {isVariation ? (
                <CustomButton
                  onPress={() => {
                    setKind("income");
                    setIsInflated(false);
                    setIsRecurringDeduction(false);
                  }}
                  style={styles.choice}
                  text={t("Income")}
                  type={kind === "income" ? "primary" : "secondary"}
                />
              ) : null}
              {creditAccounts.length ? (
                <CustomButton
                  onPress={() => {
                    setKind("credit_payment");
                    setIsInflated(false);
                    setIsRecurringDeduction(false);
                  }}
                  style={styles.choice}
                  text={t("Pay credit")}
                  type={isCreditPayment ? "primary" : "secondary"}
                />
              ) : null}
            </View>
          </>
        )}
        {isCreditPayment && (
          <>
            <CustomText
              type="body4"
              text={t("Moves money from one of your accounts to the card. The card's debt goes down by the same amount on the payment date, and your total balance does not change.")}
              style={styles.helpText}
            />
            <Field label={t("Credit card")}>
              <Dropdown
                data={creditOptions}
                dropdownPosition="bottom"
                keyboardAvoiding={false}
                labelField="label"
                onChange={item => setCreditAccountId(item.value)}
                placeholder={t("Select credit card")}
                placeholderStyle={dropdownStyles.placeholderText}
                selectedTextStyle={dropdownStyles.selectedText}
                style={dropdownStyles.input}
                value={creditAccountId}
                valueField="value"
              />
            </Field>
            <Field label={t("Pay from")}>
              <Dropdown
                data={payFromOptions}
                dropdownPosition="bottom"
                keyboardAvoiding={false}
                labelField="label"
                onChange={item => setPayFromAccountId(item.value)}
                placeholder={t("Select account")}
                placeholderStyle={dropdownStyles.placeholderText}
                selectedTextStyle={dropdownStyles.selectedText}
                style={dropdownStyles.input}
                value={payFromAccountId}
                valueField="value"
              />
            </Field>
          </>
        )}
        {(isVariation || isCreditPayment) && (
          <Field
            label={
              isCreditPayment ? t("Payment date") : t("Date (YYYY-MM-DD)")
            }
          >
            <DatePicker
              placeholder={t("Select transaction date")}
              setValue={setDate}
              value={date}
            />
          </Field>
        )}
        {isCreditPayment && creditSuggestion ? (
          <CustomText
            type="body5"
            text={t("Statement cut {cut} · due {due} · still owed on it: {statement} · owed on the card that day: {owed}", {
              cut: formatDisplayDate(creditSuggestion.cutDate),
              due: formatDisplayDate(creditSuggestion.dueDate),
              statement: formatAmount(creditSuggestion.statementAmount),
              owed: formatAmount(creditSuggestion.owedOnDate),
            })}
            style={styles.helpText}
          />
        ) : null}

        {!isCreditPayment && (
          <Field label={t("Name")}>
            <CustomTextInput
              placeholder={kind === "income" ? t("Where did the income come from?") : t("What was it?")}
              setValue={setName}
              value={name}
            />
          </Field>
        )}
        <Field label={t("Amount")}>
          <CustomTextInput
            keyboardType="decimal-pad"
            placeholder="0.00"
            setValue={value => {
              setAmount(value);
              setAmountEdited(true);
            }}
            value={amount}
          />
        </Field>

        {kind === "expense" && (
          <>
            <View style={styles.checkRow}>
              <CustomText type="body4" text={t("Inflate planned amount")} />
              <CustomCheckbox
                checked={isInflated}
                label={t("Inflate")}
                onToggle={() => setIsInflated(value => !value)}
              />
            </View>
            {isInflated && (
              <Field label={t("Amount to include in projections")}>
                <CustomTextInput
                  keyboardType="decimal-pad"
                  placeholder={t("Must be at least the actual amount")}
                  setValue={setInflatedAmount}
                  value={inflatedAmount}
                />
              </Field>
            )}
          </>
        )}
        {(kind === "expense" || kind === "savings") && (
          <>
            <View style={styles.checkRow}>
              <CustomText
                type="body4"
                text={
                  kind === "savings"
                    ? t("Recurring savings contribution")
                    : t("Recurring deduction")
                }
              />
              <CustomCheckbox
                checked={isRecurringDeduction}
                label={t("Repeat")}
                onToggle={() =>
                  setIsRecurringDeduction(value => !value)
                }
              />
            </View>
            {isRecurringDeduction && (
              <>
                <Field label={t("Repeat")}>
                  <Dropdown
                    data={[
                      { label: t("Weekly"), value: "weekly" },
                      { label: t("Monthly"), value: "monthly" },
                      { label: t("Yearly"), value: "yearly" },
                    ]}
                    dropdownPosition="bottom"
                    keyboardAvoiding={false}
                    labelField="label"
                    onChange={item => setRecurrenceFrequency(item.value)}
                    placeholder={t("Repeat frequency")}
                    placeholderStyle={dropdownStyles.placeholderText}
                    selectedTextStyle={dropdownStyles.selectedText}
                    style={dropdownStyles.input}
                    value={recurrenceFrequency}
                    valueField="value"
                  />
                </Field>
                <Field label={t("End date (optional, YYYY-MM-DD)")}>
                  <DatePicker
                    allowClear
                    placeholder={t("Leave blank to repeat until stopped")}
                    setValue={setRecurrenceEndDate}
                    value={recurrenceEndDate}
                  />
                </Field>
                {recurrenceEndDate &&
                  (!isValidLocalDate(recurrenceEndDate) ||
                    recurrenceEndDate < date) && (
                    <CustomText
                      type="body5"
                      text={t("Enter a valid end date on or after the first deduction date.")}
                      style={styles.validationMessage}
                    />
                  )}
              </>
            )}
          </>
        )}

        <Field label={t("Description (optional)")}>
          <CustomTextInput
            placeholder={t("Extra information")}
            setValue={setDescription}
            value={description}
          />
        </Field>
        {!isCreditPayment && (
        <Field label={t("Account")}>
          <Dropdown
            data={accounts}
            dropdownPosition="bottom"
            labelField="label"
            keyboardAvoiding={false}
            onChange={item => setAccountId(item.value)}
            placeholder={t("Select account")}
            placeholderStyle={dropdownStyles.placeholderText}
            selectedTextStyle={dropdownStyles.selectedText}
            style={dropdownStyles.input}
            value={accountId}
            valueField="value"
          />
        </Field>
        )}
        {!isCreditPayment && (
        <Field
          label={
            kind === "savings" ? t("Savings tag (optional)") : t("Tag (optional)")
          }
          onLayout={recordFieldLayout}
        >
          <View style={styles.tagRow}>
            <TextInput
              autoCapitalize="sentences"
              onChangeText={value => {
                setTagQuery(value);
                setTagId(null);
                setTagMenuOpen(true);
              }}
              onFocus={() => {
                setTagMenuOpen(true);
                revealField();
              }}
              onSubmitEditing={handleTagSubmit}
              placeholder={
                kind === "savings"
                  ? t("Search or create a savings tag")
                  : t("Search or create a tag")
              }
              placeholderTextColor={getColors("placeholder")}
              returnKeyType="done"
              style={[
                styles.tagInput,
                {
                  backgroundColor: getColors("input"),
                  borderColor: getColors("border"),
                  color: getColors("secondaryText"),
                },
              ]}
              value={tagQuery}
            />
            {canCreateTag && (
              <Pressable
                accessibilityRole="button"
                onPress={() => setTagColorOpen(open => !open)}
                style={[
                  styles.tagColorToggle,
                  {
                    backgroundColor: getColors("surface"),
                    borderColor: getColors("border"),
                  },
                ]}
              >
                <View
                  style={[
                    styles.colorSwatch,
                    { backgroundColor: validTagColor ? tagColor : "#4261a0" },
                  ]}
                />
                <CustomText
                  type="body5"
                  text={t("Color")}
                  style={{ color: getColors("secondaryText") }}
                />
              </Pressable>
            )}
          </View>
          {tagMenuOpen && matchingTags.length > 0 && (
            <View
              style={[
                styles.tagOptions,
                {
                  backgroundColor: getColors("surface"),
                  borderColor: getColors("border"),
                },
              ]}
            >
              <ScrollView
                keyboardShouldPersistTaps="handled"
                nestedScrollEnabled
                style={styles.tagOptionsScroll}
              >
                {matchingTags.map(tag => (
                  <Pressable
                    key={tag.value}
                    onPress={() => selectTag(tag)}
                    style={[
                      styles.tagOption,
                      {
                        backgroundColor: getColors("surface"),
                        borderBottomColor: getColors("border"),
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.colorSwatch,
                        { backgroundColor: tag.color || "#4261a0" },
                      ]}
                    />
                    <CustomText
                      type="body4"
                      text={tag.label}
                      style={{ color: getColors("secondaryText") }}
                    />
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          )}
          {canCreateTag && (
            <>
              <CustomText
                type="body5"
                text={t("Press Enter to create this tag.")}
                style={styles.tagHint}
              />
              {tagColorOpen && (
                <View style={styles.tagColorPanel}>
                  <TextInput
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={7}
                    onChangeText={value => setTagColor(value)}
                    placeholder="#4261A0"
                    placeholderTextColor={getColors("placeholder")}
                    style={[
                      styles.colorHexInput,
                      {
                        backgroundColor: getColors("input"),
                        borderColor: getColors("border"),
                        color: getColors("secondaryText"),
                      },
                    ]}
                    value={tagColor}
                  />
                  <View style={styles.tagColorOptions}>
                    {tagColors.map(color => (
                      <Pressable
                        accessibilityLabel={t("Select {color}", { color })}
                        accessibilityRole="button"
                        key={color}
                        onPress={() => setTagColor(color)}
                        style={[
                          styles.colorSwatch,
                          styles.paletteSwatch,
                          { backgroundColor: color },
                          validTagColor &&
                            tagColor.toUpperCase() === color &&
                            styles.selectedPaletteSwatch,
                        ]}
                      />
                    ))}
                  </View>
                </View>
              )}
            </>
          )}
        </Field>
        )}
        <CustomButton
          disabled={!canSave || isSaving}
          onPress={handleSave}
          style={styles.saveButton}
          text={
            isSaving
              ? t("Saving...")
              : isCreditPayment
                ? t("Save payment")
                : kind === "income"
                ? t("Add income")
                : kind === "savings"
                  ? t("Add savings")
                  : kind === "savings_use"
                    ? t("Save usage")
                    : t("Add expense")
          }
        />
      </ScrollView>
    </SafeAreaView>
  );
};

function Field({ children, label, onLayout }) {
  return (
    <View onLayout={onLayout} style={styles.field}>
      <CustomText type="body4" text={label} style={styles.fieldLabel} />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 18,
  },
  content: {
    paddingTop: 22,
    paddingBottom: 40,
  },
  title: {
    marginBottom: 16,
  },
  field: {
    marginTop: 16,
  },
  fieldLabel: {
    marginBottom: 8,
  },
  tagRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  tagInput: {
    flex: 1,
    height: 48,
    borderWidth: 2,
    paddingHorizontal: 15,
    borderRadius: 8,
    backgroundColor: "#ffffff",
    borderColor: "#ccc",
    fontSize: 16,
    color: "#000",
  },
  tagColorToggle: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 8,
    backgroundColor: "#fff",
  },
  colorSwatch: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  tagOptions: {
    marginTop: 4,
    maxHeight: 180,
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 8,
    backgroundColor: "#fff",
  },
  tagOptionsScroll: {
    maxHeight: 180,
  },
  tagOption: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#ddd",
  },
  tagHint: {
    marginTop: 6,
  },
  tagColorPanel: {
    marginTop: 8,
    gap: 8,
  },
  colorHexInput: {
    height: 42,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 8,
    backgroundColor: "#fff",
    color: "#000",
  },
  tagColorOptions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    paddingVertical: 4,
  },
  paletteSwatch: {
    width: 28,
    height: 28,
    borderRadius: 14,
  },
  selectedPaletteSwatch: {
    borderWidth: 2,
    borderColor: "#111",
  },
  choiceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 10,
  },
  choice: {
    flexGrow: 1,
    flexBasis: "45%",
  },
  helpText: {
    marginTop: 12,
  },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 18,
  },
  saveButton: {
    marginTop: 28,
  },
  validationMessage: {
    marginTop: 6,
    color: "#B54747",
  },
});

export default TransactionForm;
