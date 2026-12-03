import { ApiError } from './client';

const API_URL = import.meta.env.VITE_API_URL || '';
export const MAX_RECEIPT_SIZE = 5 * 1024 * 1024;
export const MAX_RECEIPTS = 5;

export interface ExpenseReceipt {
  id: number;
  expense_id: number;
  filename: string;
  content_type: string;
  size_bytes: number;
  uploaded_at: string;
  uploaded_by: number;
}

export function receiptMime(file: File): string | null {
  const mime = file.type.toLowerCase();
  if (['image/png', 'image/jpeg', 'application/pdf'].includes(mime)) return mime;
  if (mime !== '') return null;
  // Some mobile file pickers omit MIME metadata. The server still validates
  // the bytes, so an extension merely establishes the expected file format.
  if (/\.png$/i.test(file.name)) return 'image/png';
  if (/\.jpe?g$/i.test(file.name)) return 'image/jpeg';
  if (/\.pdf$/i.test(file.name)) return 'application/pdf';
  return null;
}

export function receiptValidationError(file: File): string | null {
  if (!receiptMime(file)) return 'Choose a PNG, JPEG or PDF file.';
  if (!file.size) return 'The file is empty.';
  if (file.size > MAX_RECEIPT_SIZE) return 'Each receipt must be 5 MB or smaller.';
  return null;
}

async function request(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  const token = localStorage.getItem('token');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${API_URL}/api/receipts${path}`, {
    ...options, headers, cache: 'no-store',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText }));
    throw new ApiError(body.error || 'Receipt request failed', response.status);
  }
  return response;
}

export const receiptApi = {
  async list(expenseId: number): Promise<{ receipts: ExpenseReceipt[] }> {
    return (await request(`/expense/${expenseId}`)).json();
  },
  async upload(expenseId: number, file: File): Promise<{ receipt: ExpenseReceipt }> {
    const error = receiptValidationError(file);
    if (error) throw new Error(error);
    return (await request(`/expense/${expenseId}`, {
      method: 'POST', body: file,
      headers: { 'Content-Type': receiptMime(file)!, 'X-Receipt-Filename': encodeURIComponent(file.name) },
    })).json();
  },
  async download(id: number): Promise<Blob> {
    return (await request(`/${id}`)).blob();
  },
  async remove(id: number): Promise<void> {
    await request(`/${id}`, { method: 'DELETE' });
  },
};

export function saveReceiptDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Allow browsers to start the download before releasing the Blob.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function receiptSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.ceil(bytes / 1024))} KB`;
}
