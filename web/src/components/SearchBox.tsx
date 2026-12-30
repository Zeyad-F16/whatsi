import { Search, X } from 'lucide-react';
import { IconButton } from './Button';

export function SearchBox({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="relative w-full sm:w-72">
      <Search size={17} aria-hidden="true" className="pointer-events-none absolute start-4 top-1/2 -translate-y-1/2 text-muted" />
      <input type="text" role="searchbox" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} className="h-11 w-full rounded-full bg-surface ps-11 pe-11 text-sm pointer-coarse:text-base shadow-card transition-shadow focus:ring-2 focus:ring-action focus:outline-none" />
      {value && <IconButton label="مسح البحث" className="absolute end-1 top-1/2 -translate-y-1/2" onClick={() => onChange('')}><X size={16} /></IconButton>}
    </div>
  );
}
