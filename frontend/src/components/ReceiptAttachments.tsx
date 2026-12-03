import { useEffect, useState } from 'react';
import { Download, FileText, Paperclip, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MAX_RECEIPTS, receiptApi, receiptSize, saveReceiptDownload, type ExpenseReceipt } from '@/api/receipts';
import ReceiptFilePicker from './ReceiptFilePicker';

interface ReceiptAttachmentsProps {
  expenseId: number;
  readOnly?: boolean;
  compact?: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onPendingChange?: (pending: boolean) => void;
}

export default function ReceiptAttachments({ expenseId, readOnly = false, compact = false, disabled = false, onBusyChange, onPendingChange }: ReceiptAttachmentsProps) {
  const [receipts, setReceipts] = useState<ExpenseReceipt[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [workingId, setWorkingId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const busy = uploading || workingId !== null;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError('');
    receiptApi.list(expenseId).then((data) => {
      if (active) setReceipts(data.receipts);
    }).catch((err) => {
      if (active) setLoadError(err instanceof Error ? err.message : 'Could not load receipts.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [expenseId, loadAttempt]);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => { onBusyChange?.(false); };
  }, [busy, onBusyChange]);

  useEffect(() => {
    onPendingChange?.(files.length > 0);
    return () => { onPendingChange?.(false); };
  }, [files.length, onPendingChange]);

  async function upload() {
    if (files.length === 0 || uploading) return;
    setUploading(true);
    setActionError('');
    const failed: File[] = [];
    const problems: string[] = [];
    const added: ExpenseReceipt[] = [];
    try {
      for (const file of files) {
        try {
          const result = await receiptApi.upload(expenseId, file);
          added.push(result.receipt);
        } catch (err) {
          failed.push(file);
          problems.push(`${file.name}: ${err instanceof Error ? err.message : 'Upload failed.'}`);
        }
      }
      setReceipts((previous) => [...previous, ...added]);
      setFiles(failed);
      if (problems.length > 0) setActionError(problems.join(' '));
    } finally {
      setUploading(false);
    }
  }

  async function download(receipt: ExpenseReceipt) {
    setWorkingId(receipt.id);
    setActionError('');
    try {
      saveReceiptDownload(await receiptApi.download(receipt.id), receipt.filename);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not download receipt.');
    } finally {
      setWorkingId(null);
    }
  }

  async function remove(receipt: ExpenseReceipt) {
    setWorkingId(receipt.id);
    setActionError('');
    try {
      await receiptApi.remove(receipt.id);
      setReceipts((previous) => previous.filter((item) => item.id !== receipt.id));
      setConfirmDeleteId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not remove receipt.');
    } finally {
      setWorkingId(null);
    }
  }

  return (
    <section aria-label="Receipts" className={compact ? 'space-y-3 min-w-0' : 'border-t pt-5 space-y-3 min-w-0'}>
      <div>
        <h2 className="text-base font-semibold flex items-center gap-1.5"><Paperclip size={17} aria-hidden="true" /> Receipts {!loading && !loadError && `(${receipts.length})`}</h2>
        {!readOnly && <p className="text-xs text-slate-500 mt-1">Attachments are shared with the group. Uploads and removals save immediately.</p>}
      </div>
      {loading ? <p role="status" className="text-sm text-slate-500">Loading receipts…</p> : loadError ? (
        <div className="text-sm text-red-700 space-y-2">
          <p role="alert">{loadError}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => setLoadAttempt((i) => i + 1)}>Try again</Button>
        </div>
      ) : (
        <>
          {receipts.length ? (
            <ul className="space-y-2">
              {receipts.map((receipt) => (
                <li key={receipt.id} className="border rounded-md px-3 py-2 bg-white space-y-2">
                  <div className="flex items-center gap-2">
                    <FileText size={18} className="shrink-0 text-slate-500" aria-hidden="true" />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium break-words">{receipt.filename}</p>
                      <p className="text-xs text-slate-500">{receiptSize(receipt.size_bytes)}</p>
                    </div>
                    <Button type="button" variant="outline" size="icon" aria-label={`Download ${receipt.filename}`}
                      disabled={disabled || busy} onClick={() => void download(receipt)}><Download size={16} aria-hidden="true" /></Button>
                    {!readOnly && <Button type="button" variant="ghost" size="icon" disabled={disabled || busy}
                      className="text-red-700" aria-label={`Delete ${receipt.filename}`}
                      onClick={() => setConfirmDeleteId(receipt.id)}><Trash2 size={16} aria-hidden="true" /></Button>}
                  </div>
                  {!readOnly && confirmDeleteId === receipt.id && (
                    <div className="flex items-center flex-wrap gap-2 text-xs bg-red-50 p-2 rounded-md">
                      <span className="flex-1 min-w-[7rem] text-red-700">Remove this receipt for the whole group?</span>
                      <Button type="button" size="sm" variant="destructive" disabled={disabled || busy} onClick={() => void remove(receipt)}>Remove receipt</Button>
                      <Button type="button" size="sm" variant="outline" disabled={disabled || busy} onClick={() => setConfirmDeleteId(null)}>Cancel</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-slate-500">No receipts attached.</p>}
          {!readOnly && (
            <div className="space-y-2">
              <ReceiptFilePicker files={files} onChange={setFiles} slots={MAX_RECEIPTS - receipts.length} disabled={disabled || busy} />
              {!!files.length && (
                <Button type="button" variant="outline" disabled={disabled || busy || files.length > MAX_RECEIPTS - receipts.length} onClick={() => void upload()}>
                  {uploading ? 'Uploading…' : `Upload ${files.length} receipt${files.length === 1 ? '' : 's'}`}
                </Button>
              )}
            </div>
          )}
          {actionError && <p role="alert" className="text-sm text-red-700 break-words">{actionError}</p>}
        </>
      )}
    </section>
  );
}
