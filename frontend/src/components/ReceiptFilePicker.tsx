import { useId, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { MAX_RECEIPTS, receiptSize, receiptValidationError } from '@/api/receipts';

export default function ReceiptFilePicker({ files, onChange, slots = MAX_RECEIPTS, disabled = false }: {
  files: File[];
  onChange: (files: File[]) => void;
  slots?: number;
  disabled?: boolean;
}) {
  const id = useId();
  const [error, setError] = useState('');
  const remainingSlots = Math.max(0, slots - files.length);

  return (
    <div className="space-y-2 min-w-0">
      <div>
        <Label htmlFor={id} className="flex items-center gap-1.5"><Paperclip size={15} aria-hidden="true" /> Add receipts (optional)</Label>
        <p className="text-xs text-slate-500 mt-1">PNG, JPEG or PDF · up to 5 MB each · {remainingSlots} attachment slot{remainingSlots === 1 ? '' : 's'} available.</p>
      </div>
      <input
        type="file"
        id={id}
        multiple
        accept=".png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf"
        disabled={disabled || files.length >= slots}
        className="block w-full min-w-0 text-xs text-slate-600 file:mr-2 file:px-3 file:py-2.5 file:border file:rounded-md file:bg-white file:font-medium file:text-slate-800 file:cursor-pointer disabled:opacity-50"
        onChange={(event) => {
          const picked = Array.from(event.currentTarget.files || []);
          const next = [...files];
          const failures: string[] = [];
          for (const file of picked) {
            if (next.length >= slots) {
              failures.push(`Only ${MAX_RECEIPTS} receipts can be attached to an expense.`);
              break;
            }
            const problem = receiptValidationError(file);
            if (problem) failures.push(`${file.name}: ${problem}`);
            else next.push(file);
          }
          setError(failures.join(' '));
          onChange(next);
          event.currentTarget.value = '';
        }}
      />
      {error && <p role="alert" className="text-xs text-red-700 break-words">{error}</p>}
      {files.length > 0 && (
        <ul className="space-y-1">
          {files.map((file, index) => (
            <li key={index} className="border bg-slate-50 rounded-md px-2 py-1 flex items-center gap-2 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{file.name}</p>
                <p className="text-xs text-slate-500">{receiptSize(file.size)} · Ready to upload</p>
              </div>
              <Button type="button" variant="ghost" size="icon" disabled={disabled}
                aria-label={`Remove ${file.name}`} onClick={() => {
                  onChange(files.filter((_, i) => index !== i));
                  setError('');
                }}>
                <X size={16} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
