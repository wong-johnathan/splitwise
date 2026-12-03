import { useParams } from 'react-router-dom';
import ExpenseForm from '@/components/ExpenseForm';

export default function EditExpense() {
  const { groupId, expenseId } = useParams<{ groupId: string; expenseId: string }>();
  return <ExpenseForm key={`${groupId}/${expenseId}`} groupId={Number(groupId)} expenseId={Number(expenseId)} />;
}
