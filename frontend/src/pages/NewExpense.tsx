import { useParams } from 'react-router-dom';
import ExpenseForm from '@/components/ExpenseForm';

export default function NewExpense() {
  const { id } = useParams<{ id: string }>();
  return <ExpenseForm key={id} groupId={Number(id)} />;
}
