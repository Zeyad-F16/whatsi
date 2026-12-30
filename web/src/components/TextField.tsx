import { useId, type InputHTMLAttributes, type ReactNode } from 'react';

export function TextField({ label, action, className = '', ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; action?: ReactNode }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-2 block text-sm font-medium">{label}</label>
      <div className="relative">
        <input id={id} className={`h-12 w-full rounded-md border border-field bg-surface ps-4 text-base transition-colors hover:border-mark-3 focus:border-action focus:outline-none focus:ring-3 focus:ring-action/10 disabled:bg-subtle disabled:text-muted disabled:hover:border-field ${action ? 'pe-12' : 'pe-4'}`} {...props} />
        {action && <div className="absolute inset-y-0 end-1.5 flex items-center">{action}</div>}
      </div>
    </div>
  );
}
