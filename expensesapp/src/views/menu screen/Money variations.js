import React, { useCallback, useMemo, useState } from "react";
import { accountLabel, t, useLanguage } from "../../i18n/i18n";
import { Alert, ScrollView, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { SafeAreaView } from "react-native-safe-area-context";
import CustomButton from "../../components/customButton/customButton";
import CustomText from "../../components/customText/customText";
import {
  deleteAccountTransfer,
  deleteExpense,
  getExpensesBy,
  getLocalDate,
  stopExpenseRecurrence,
} from "../../utils/database_connector";
import { isCreditAccount } from "../../utils/creditAccountSchedule";
import { formatDisplayDate } from "../../utils/dateFormatting";
import { dateOptions, EntryCard, money, Section, styles, useFinanceData } from "./Shared";
export default function MoneyVariationsScreen({ navigation }) {
  useLanguage();
  const { data, error, reload } = useFinanceData();
  const [transactions, setTransactions] = useState([]);

  const reloadTransactions = useCallback(async () => {
    try {
      setTransactions(await getExpensesBy());
    } catch (loadError) {
      console.error("Failed to load money variations:", loadError);
      Alert.alert(t("Could not load transactions"), t("Please try again."));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      reloadTransactions();
    }, [reloadTransactions]),
  );

  const currency = data?.salary?.currency || "";
  const transactionWindow = useMemo(() => {
    const today = new Date();
    const currentYear = getLocalDate(today).slice(0, 4);
    const firstDate = new Date(today);
    const dayOfMonth = firstDate.getDate();
    firstDate.setDate(1);
    firstDate.setFullYear(firstDate.getFullYear() - 1);
    const lastDayOfMonth = new Date(
      firstDate.getFullYear(),
      firstDate.getMonth() + 1,
      0,
    ).getDate();
    firstDate.setDate(Math.min(dayOfMonth, lastDayOfMonth));
    return {
      from: getLocalDate(firstDate),
      to: `${currentYear}-12-31`,
    };
  }, []);
  const visibleTransactions = useMemo(
    () =>
      transactions.filter(transaction => {
        const date = String(transaction.date).slice(0, 10);
        return date >= transactionWindow.from && date <= transactionWindow.to;
      }),
    [transactions, transactionWindow],
  );
  const recurringTransactions = visibleTransactions.filter(
    transaction => transaction.recurrence_frequency,
  );
  const otherTransactions = visibleTransactions.filter(
    transaction => !transaction.recurrence_frequency,
  );

  const creditAccountIds = new Set(
    (data?.accounts || []).filter(isCreditAccount).map(account => account.id),
  );
  const creditPayments = (data?.accountTransfers || []).filter(
    transfer =>
      creditAccountIds.has(transfer.to_account_id) &&
      String(transfer.date).slice(0, 10) >= transactionWindow.from,
  );
  const confirmDeleteCreditPayment = payment =>
    Alert.alert(
      t("Delete credit card payment"),
      t("Delete the {amount} payment from {from} to {card} on {date}? The card's debt will show again from that date.", {
        amount: money(payment.amount, currency),
        from: accountLabel(payment.from_account_name) || t("the source account"),
        card: accountLabel(payment.to_account_name) || t("the destination account"),
        date: formatDisplayDate(payment.date),
      }),
      [
        { text: t("Cancel"), style: "cancel" },
        {
          text: t("Delete"),
          style: "destructive",
          onPress: async () => {
            try {
              await deleteAccountTransfer(payment.id);
              await reload();
            } catch (deleteError) {
              console.error("Failed to delete credit payment:", deleteError);
              Alert.alert(
                t("Could not delete transaction"),
                deleteError instanceof Error
                  ? deleteError.message
                  : t("Please try again."),
              );
            }
          },
        },
      ],
    );

  const renderTransactionGroups = items => {
    const months = new Map();
    for (const transaction of items) {
      const month = String(transaction.date).slice(0, 7);
      const monthTransactions = months.get(month) || [];
      monthTransactions.push(transaction);
      months.set(month, monthTransactions);
    }

    return [...months.entries()].map(([month, monthTransactions]) => (
      <View key={month}>
        <CustomText
          type="header3"
          text={formatDisplayDate(`${month}-01`).slice(3)}
          style={localStyles.monthHeading}
        />
        {monthTransactions.map(transaction => (
          <EntryCard key={transaction.id} title={transaction.name}>
            {dateOptions(
              `${formatDisplayDate(transaction.date)}  ·  ${
                transaction.kind === "income" ? "+" : "-"
              }${money(
                transaction.inflated_value ?? transaction.value,
                currency,
              )}`,
            )}
            {transaction.inflated_value !== null &&
            transaction.inflated_value !== undefined ? (
              dateOptions(
                t("Actual Value: {amount}", { amount: money(transaction.value, currency) }),
              )
            ) : null}
            {transaction.recurrence_frequency
              ? dateOptions(
                  Number(transaction.recurrence_active ?? 1) === 0
                    ? t("Repeat stopped · was {frequency}", { frequency: t(transaction.recurrence_frequency) })
                    : `${t("Repeats {frequency}", { frequency: t(transaction.recurrence_frequency) })}${
                        transaction.recurrence_end_date
                          ? ` ${t("until {date}", { date: formatDisplayDate(transaction.recurrence_end_date) })}`
                          : ""
                      }`,
                )
              : null}
            {transaction.recurrence_frequency &&
            Number(transaction.recurrence_active ?? 1) === 1 ? (
              <CustomButton
                onPress={() =>
                  Alert.alert(
                    t("Stop recurring deduction"),
                    t("Stop future {frequency} deductions for {name}? The original deduction and occurrences already passed will remain in your history.", {
                      frequency: t(transaction.recurrence_frequency),
                      name: transaction.name,
                    }),
                    [
                      { text: t("Cancel"), style: "cancel" },
                      {
                        text: t("Stop repeating"),
                        style: "destructive",
                        onPress: async () => {
                          try {
                            await stopExpenseRecurrence(transaction.id);
                            await reloadTransactions();
                          } catch (stopError) {
                            console.error(
                              "Failed to stop recurring deduction:",
                              stopError,
                            );
                            Alert.alert(
                              t("Could not stop recurrence"),
                              stopError instanceof Error
                                ? stopError.message
                                : t("Please try again."),
                            );
                          }
                        },
                      },
                    ],
                  )
                }
                style={styles.inlineButton}
                text={t("Stop repeating")}
                type="secondary"
              />
            ) : null}
            {transaction.tags ? dateOptions(transaction.tags) : null}
            {transaction.description
              ? dateOptions(transaction.description)
              : null}
            <CustomButton
              onPress={() =>
                Alert.alert(
                  t("Delete transaction"),
                  `${t('Permanently delete "{name}"?', { name: transaction.name })}${
                    transaction.recurrence_frequency
                      ? ` ${t("This also removes its recurring schedule and all projected occurrences. Past occurrences are calculated from this schedule and are not separate saved transactions.")}`
                      : ""
                  } ${t("This cannot be undone.")}`,
                  [
                    { text: t("Cancel"), style: "cancel" },
                    {
                      text: t("Delete"),
                      style: "destructive",
                      onPress: async () => {
                        try {
                          await deleteExpense(transaction.id);
                          await reloadTransactions();
                        } catch (deleteError) {
                          console.error(
                            "Failed to delete money variation:",
                            deleteError,
                          );
                          Alert.alert(
                            t("Could not delete transaction"),
                            deleteError instanceof Error
                              ? deleteError.message
                              : t("Please try again."),
                          );
                        }
                      },
                    },
                  ],
                )
              }
              style={styles.inlineButton}
              text={t("Delete transaction")}
              type="warning"
            />
          </EntryCard>
        ))}
      </View>
    ));
  };

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <CustomText type="header2" text={t("Money variations")} />
        <CustomText
          type="body1"
          text={t("Add income or deductions on any past, current, or future date.")}
          style={styles.intro}
        />
        <CustomButton
          onPress={() => navigation.navigate("Add general expense")}
          style={styles.actionButton}
          text={t("Add money variation")}
        />
        {creditAccountIds.size ? (
          <CustomButton
            onPress={() =>
              navigation.navigate("Add general expense", {
                initialKind: "credit_payment",
              })
            }
            style={styles.actionButton}
            text={t("Pay credit card")}
            type="secondary"
          />
        ) : null}
        {creditAccountIds.size ? (
          <Section title={t("Credit card payments")}>
            {creditPayments.map(payment => (
              <EntryCard
                key={payment.id}
                title={t("{from} → {card}", {
                  from: accountLabel(payment.from_account_name),
                  card: accountLabel(payment.to_account_name),
                })}
              >
                {dateOptions(
                  `${formatDisplayDate(payment.date)}  ·  ${money(
                    payment.amount,
                    currency,
                  )}`,
                )}
                {payment.recurrence_frequency
                  ? dateOptions(
                      t("Repeats {frequency}", {
                        frequency: t(payment.recurrence_frequency),
                      }),
                    )
                  : null}
                {payment.description ? dateOptions(payment.description) : null}
                <CustomButton
                  onPress={() => confirmDeleteCreditPayment(payment)}
                  style={styles.inlineButton}
                  text={t("Delete payment")}
                  type="warning"
                />
              </EntryCard>
            ))}
            {creditPayments.length === 0
              ? dateOptions(t("No credit card payments yet. Use \"Pay credit card\" to schedule one before the card's payment date."))
              : null}
          </Section>
        ) : null}
        <Section title={t("Repeating transactions")}>
          {error ? dateOptions(t("Could not load your account settings.")) : null}
          {renderTransactionGroups(recurringTransactions)}
          {recurringTransactions.length === 0
            ? dateOptions(t("No repeating transactions in this date range."))
            : null}
        </Section>
        <Section title={t("Other transactions")}>
          {renderTransactionGroups(otherTransactions)}
          {otherTransactions.length === 0
            ? dateOptions(t("No other transactions in this date range."))
            : null}
        </Section>
      </ScrollView>
    </SafeAreaView>
  );
}

const localStyles = {
  monthHeading: {
    marginTop: 16,
  },
};
