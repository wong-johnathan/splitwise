import { useState, useId } from 'react';
import { Check, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface Category {
  id: number;
  name: string;
  color: string;
  icon: string | null;
}

interface CategoryPickerProps {
  categories: Category[];
  selectedId: number | '';
  onSelect: (id: number | '') => void;
  /** IDs used for "recent" ordering — most recent first */
  recentIds?: number[];
}

const RECENT_LIMIT = 8;

export default function CategoryPicker({
  categories,
  selectedId,
  onSelect,
  recentIds,
}: CategoryPickerProps) {
  const [showModal, setShowModal] = useState(false);
  const [query, setQuery] = useState('');
  const labelId = useId();
  const closeModal = () => { setShowModal(false); setQuery(''); };

  // Order categories: recent first, then rest, limited to RECENT_LIMIT for the pills
  const orderedForDisplay = [...categories].sort((a, b) => {
    if (!recentIds) return a.name.localeCompare(b.name);
    const aIdx = recentIds.indexOf(a.id);
    const bIdx = recentIds.indexOf(b.id);
    if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
    if (aIdx !== -1) return -1;
    if (bIdx !== -1) return 1;
    return a.name.localeCompare(b.name);
  });

  const recentPills = orderedForDisplay.slice(0, RECENT_LIMIT);
  const hasMore = categories.length > RECENT_LIMIT;

  const isNoneSelected = selectedId === '';

  const selectedCategory = categories.find((c) => c.id === selectedId);
  const visibleCategories = orderedForDisplay.filter((c) => c.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  return (
    <div className="space-y-2">
      <p id={labelId} className="text-sm font-medium leading-none">
        Category
      </p>

      {/* Pills row */}
      <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby={labelId}>
        {/* "None" pill */}
        <button
          type="button"
          onClick={() => onSelect('')}
          aria-pressed={isNoneSelected}
          className={`inline-flex items-center gap-1 px-3 py-2 min-h-9 rounded-full text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
            isNoneSelected
              ? 'bg-gray-800 text-white border-gray-800'
              : 'bg-white text-gray-500 border-gray-200 hover:border-gray-300'
          }`}
        >
          None
        </button>

        {/* Recent category pills */}
        {recentPills.map((cat) => {
          const isSelected = selectedId === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelect(isSelected ? '' : cat.id)}
              aria-pressed={isSelected}
              className={`inline-flex items-center gap-1 px-3 py-2 min-h-9 rounded-full text-xs font-medium border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                isSelected
                  ? 'bg-slate-100 border-slate-500 text-slate-900'
                  : 'bg-white border-gray-200 hover:border-gray-300'
              }`}
            >
              {cat.icon && <span aria-hidden="true">{cat.icon}</span>}
              {cat.name}{isSelected && <Check className="h-3 w-3" aria-hidden="true" />}
            </button>
          );
        })}

        {/* "All categories" pill (only when there are more than fit in pills) */}
        {hasMore && (
          <button
            type="button"
            onClick={() => setShowModal(true)}
            aria-label={`${categories.length - RECENT_LIMIT} more categories`}
            aria-haspopup="dialog"
            className="inline-flex items-center gap-1 px-3 py-2 min-h-9 rounded-full text-xs font-medium border border-dashed border-gray-300 bg-white text-gray-500 hover:border-gray-400 hover:text-gray-700 transition-colors"
          >
            +{categories.length - RECENT_LIMIT} more
          </button>
        )}
      </div>

      {/* Selected category label */}
      {selectedCategory && !isNoneSelected && (
        <p className="text-xs text-slate-600">
          Selected: {selectedCategory.icon && `${selectedCategory.icon} `}{selectedCategory.name}
        </p>
      )}

      {/* Modal: full category list */}
      <Dialog open={showModal} onClose={closeModal}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Choose a category</DialogTitle>
          </DialogHeader>

          <div className="relative mb-3">
            <Search aria-hidden="true" className="absolute top-1/2 left-3 -translate-y-1/2 h-4 w-4 text-slate-500" />
            <Input type="search" aria-label="Search categories" placeholder="Search categories" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-9" />
          </div>
          <div className="max-h-64 overflow-y-auto space-y-1 mb-3 pr-1">
            {!query.trim() && <button
              type="button" aria-pressed={isNoneSelected}
              onClick={() => { onSelect(''); closeModal(); }}
              className={`w-full text-left px-3 py-2 rounded-md text-sm transition-colors flex items-center gap-2 ${
                isNoneSelected ? 'bg-gray-100 font-medium' : 'hover:bg-gray-50'
              }`}
            >
              <span className="w-5 h-5 rounded-full bg-gray-200 inline-flex items-center justify-center text-xs text-gray-500">—</span>
              No category
            </button>}
            {visibleCategories.length === 0 && <p className="text-sm text-center text-slate-600 py-4" role="status">No matching categories</p>}
            {visibleCategories.map((cat) => {
              const isSelected = selectedId === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => { onSelect(cat.id); closeModal(); }}
                  aria-pressed={isSelected}
                  className={`w-full text-left px-3 py-2 rounded-md text-sm transition-colors flex items-center gap-2 ${
                    isSelected ? 'font-medium bg-slate-100 text-slate-900' : 'hover:bg-gray-50'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="w-5 h-5 rounded-full inline-flex items-center justify-center text-xs text-white"
                    style={{ backgroundColor: cat.color }}
                  >
                    {cat.icon || '•'}
                  </span>
                  {cat.name}
                  {isSelected && <Check className="ml-auto w-4 h-4" aria-hidden="true" />}
                </button>
              );
            })}
          </div>

          <div className="border-t pt-3 text-center">
            <button
              type="button"
              onClick={closeModal}
              className="text-sm text-gray-500 hover:text-gray-700 font-medium py-1"
            >
              Close
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
