import TransactionForm from "./TransactionForm";

export default function TodayExpenseAddScreen({ navigation, route }) {
  return (
    <TransactionForm
      initialKind={route?.params?.initialKind ?? null}
      navigation={navigation}
    />
  );
}
