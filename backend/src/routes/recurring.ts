import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth';
import { RecurrenceValidationError } from '../services/recurring-dates';
import {
  createRecurringSchedule, deleteRecurringSchedule, listRecurringSchedules,
  RecurringRequestError, updateRecurringSchedule,
} from '../services/recurring';

const router = Router();
router.use(requireAuth);

function positiveId(value: unknown, label: string): number {
  const id = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))
    ? Number(value) : NaN;
  if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
    throw new RecurrenceValidationError(`Choose a valid ${label}`);
  }
  return id;
}

function sendError(res: Response, error: unknown) {
  if (error instanceof RecurrenceValidationError) return res.status(400).json({ error: error.message });
  if (error instanceof RecurringRequestError) return res.status(error.status).json({ error: error.message });
  console.error('Recurring expenses request failed:', error);
  return res.status(500).json({ error: 'Could not process the recurring expense. Please try again.' });
}

router.get('/', async (req: AuthRequest, res) => {
  try {
    const groupId = positiveId(req.query.groupId, 'group');
    const schedules = await listRecurringSchedules(groupId, req.userId!);
    res.json({ schedules });
  } catch (error) { sendError(res, error); }
});

router.post('/', async (req: AuthRequest, res) => {
  try {
    const { groupId, expenseId, frequency, nextDate } = req.body || {};
    const schedule = await createRecurringSchedule({
      groupId: positiveId(groupId, 'group'),
      expenseId: positiveId(expenseId, 'template expense'),
      actorId: req.userId!,
      frequency,
      nextDate,
    });
    res.status(201).json({ schedule });
  } catch (error) { sendError(res, error); }
});

router.patch('/:id', async (req: AuthRequest, res) => {
  try {
    const id = positiveId(req.params.id, 'schedule');
    const { active, nextDate } = req.body || {};
    const schedule = await updateRecurringSchedule(id, req.userId!, { active, nextDate });
    res.json({ schedule });
  } catch (error) { sendError(res, error); }
});

router.delete('/:id', async (req: AuthRequest, res) => {
  try {
    const id = positiveId(req.params.id, 'schedule');
    await deleteRecurringSchedule(id, req.userId!);
    res.json({ message: 'Schedule deleted. Existing expenses are unchanged.' });
  } catch (error) { sendError(res, error); }
});

export default router;
