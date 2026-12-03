import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { receiptApi, saveReceiptDownload } from '@/api/receipts';
import ReceiptAttachments from '../ReceiptAttachments';

vi.mock('@/api/receipts', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/api/receipts')>();
  return {
    ...original,
    receiptApi: { list: vi.fn(), upload: vi.fn(), download: vi.fn(), remove: vi.fn() },
    saveReceiptDownload: vi.fn(),
  };
});

const receipt = {
  id: 14, expense_id: 8, filename: 'Dinner.pdf', content_type: 'application/pdf',
  size_bytes: 16384, uploaded_by: 2, uploaded_at: '2026-12-03',
};

describe('ReceiptAttachments', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(receiptApi.list).mockResolvedValue({ receipts: [receipt] });
  });
  afterEach(cleanup);

  it('only offers download to read-only viewers', async () => {
    const blob = new Blob(['%PDF-'], { type: 'application/pdf' });
    vi.mocked(receiptApi.download).mockResolvedValue(blob);
    render(<ReceiptAttachments expenseId={8} readOnly compact />);
    expect(await screen.findByText('Dinner.pdf')).toBeInTheDocument();
    expect(screen.queryByLabelText(/add receipts/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Dinner.pdf' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download Dinner.pdf' }));
    await waitFor(() => expect(saveReceiptDownload).toHaveBeenCalledWith(blob, 'Dinner.pdf'));
  });

  it('offers a retry for an unavailable receipt list', async () => {
    vi.mocked(receiptApi.list).mockRejectedValueOnce(new Error('Offline'));
    render(<ReceiptAttachments expenseId={8} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Dinner.pdf')).toBeInTheDocument();
  });

  it('validates staged files and retains only failed uploads for retry', async () => {
    const first = new File(['PNG'], 'Receipt.png', { type: 'image/png' });
    const second = new File(['PDF'], 'Invoice.pdf', { type: 'application/pdf' });
    const unsupported = new File(['x'], 'Receipt.txt', { type: 'text/plain' });
    const firstReceipt = { ...receipt, id: 15, filename: 'Receipt.png', content_type: 'image/png' };
    vi.mocked(receiptApi.upload).mockResolvedValueOnce({ receipt: firstReceipt }).mockRejectedValueOnce(new Error('Offline'));
    render(<ReceiptAttachments expenseId={8} />);
    const picker = await screen.findByLabelText(/add receipts/i);
    fireEvent.change(picker, { target: { files: [unsupported, first, second] } });
    expect(screen.getByText(/choose a PNG, JPEG or PDF/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Upload 2 receipts' }));
    expect(await screen.findByText(/Invoice.pdf: Offline/)).toBeInTheDocument();
    expect(screen.getByText('Receipt.png')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload 1 receipt' })).toBeEnabled();
    vi.mocked(receiptApi.upload).mockResolvedValueOnce({ receipt: { ...receipt, id: 16, filename: 'Invoice.pdf' } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload 1 receipt' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Upload 1 receipt' })).not.toBeInTheDocument());
    expect(receiptApi.upload).toHaveBeenLastCalledWith(8, second);
  });

  it('requires confirmation before removing a receipt from the group', async () => {
    vi.mocked(receiptApi.remove).mockResolvedValue(undefined);
    render(<ReceiptAttachments expenseId={8} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Dinner.pdf' }));
    expect(receiptApi.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove receipt' }));
    await waitFor(() => expect(receiptApi.remove).toHaveBeenCalledWith(14));
    expect(await screen.findByText('No receipts attached.')).toBeInTheDocument();
  });
});
